import { lstat } from "node:fs/promises";
import { createConnection, type Socket } from "node:net";
import type { Stats } from "node:fs";

export type CredentialBadge = { kind: "unknown" } | { kind: "locked" } | { kind: "active"; secondsLeft: number };
const UNKNOWN = { kind: "unknown" } as const;
const LOCKED = { kind: "locked" } as const;
const INTERVAL = 1000;
const TIMEOUT = 250;
const PARENT = "/run/trailcam-credential-status";
const ENDPOINT = `${PARENT}/status.sock`;
const ANCESTORS = ["/", "/run", PARENT] as const;
interface BadgeIO {
	inspect(path: string): Promise<Pick<Stats, "uid" | "gid" | "mode" | "isDirectory" | "isSocket">>;
	connect(): Socket;
}
const SYSTEM: BadgeIO = { inspect: path => lstat(path), connect: () => createConnection({ path: ENDPOINT }) };

const RAINBOW = "\x1b[91mS\x1b[38;5;208ma\x1b[93ms \x1b[92mM\x1b[96mo\x1b[94md\x1b[95me\x1b[39m";

export function formatCredentialBadge(badge: CredentialBadge, color: boolean): string {
	if (badge.kind === "unknown") return "Status unavailable";
	if (badge.kind === "locked") return color ? "\x1b[32m🔒 Credentials locked\x1b[39m" : "🔒 Credentials locked";
	// Hours and minutes, rounded up so an active grant never reads 0h00m.
	const totalMinutes = Math.ceil(badge.secondsLeft / 60);
	const minutes = String(totalMinutes % 60).padStart(2, "0");
	return `🫈 ${color ? RAINBOW : "Sas Mode"} ${Math.floor(totalMinutes / 60)}h${minutes}m left`;
}

interface Observation {
	badge: CredentialBadge;
	validMs: number;
}

/** The server samples on accept; it must not replay cached grants. Subtract the whole round-trip conservatively. */
export function decodeCredentialObservation(wire: string, elapsedMs: number): Observation {
	const unavailable = { badge: UNKNOWN, validMs: 0 };
	let sample;
	try {
		sample = JSON.parse(wire);
	} catch {
		return unavailable;
	}
	if (!sample || !Number.isFinite(elapsedMs) || elapsedMs < 0 || elapsedMs >= TIMEOUT) return unavailable;
	if (!Number.isFinite(sample.valid_for_ms)) return unavailable;
	const validMs = Math.min(INTERVAL + TIMEOUT, sample.valid_for_ms) - elapsedMs;
	if (validMs <= 0) return unavailable;
	if (sample.mode === "locked" && sample.seconds_left == null) return { badge: LOCKED, validMs };
	if (sample.mode !== "active" || !Number.isFinite(sample.seconds_left) || sample.seconds_left > 86400) return unavailable;
	const remainingMs = sample.seconds_left * 1000 - elapsedMs;
	if (remainingMs <= 0) return unavailable;
	return { badge: { kind: "active", secondsLeft: Math.ceil(remainingMs / 1000) }, validMs: Math.min(validMs, remainingMs) };
}

/** A bounded, receive-only exchange. A partial response, timeout or disconnect isn't evidence of a lock. */
function sampleSocket(io: BadgeIO): Promise<string> {
	const { promise, resolve } = Promise.withResolvers<string>();
	const socket = io.connect();
	let text = "";
	const finish = (result: string) => {
		clearTimeout(timer);
		socket.destroy();
		resolve(result);
	};
	const timer = setTimeout(() => finish(""), TIMEOUT);
	socket.on("data", (chunk: Buffer) => {
		if (text.length + chunk.length > 256) finish("");
		else text += chunk.toString("latin1");
	});
	socket.once("end", () => finish(text));
	socket.once("error", () => finish(""));
	return promise;
}

/** The system manager owns every tested path. The alternate I/O is a test seam, not a setting. */
export function watchCredentialBadge(onChange: (badge: CredentialBadge) => void, io: BadgeIO = SYSTEM): () => void {
	let current: CredentialBadge | undefined;
	let stopped = false;
	let pending = false;
	let expiry: NodeJS.Timeout | undefined;
	function publish(next: CredentialBadge) {
		if (stopped) return;
		if (
			next.kind === current?.kind &&
			(next.kind !== "active" || (current.kind === "active" && current.secondsLeft === next.secondsLeft))
		) return;
		current = next;
		onChange(next);
	}
	publish(UNKNOWN);
	if (process.platform !== "linux" || !process.getgid) return () => {};
	const gid = process.getgid();
	async function trusted() {
		for (const path of ANCESTORS) {
			const dir = await io.inspect(path);
			if (!dir.isDirectory() || dir.uid !== 0 || (dir.mode & 0o022)) return false;
		}
		const node = await io.inspect(ENDPOINT);
		return gid !== 0 && node.isSocket() && node.uid === 0 && node.gid === gid && (node.mode & 0o7777) === 0o660;
	}
	async function poll() {
		if (pending || stopped) return;
		pending = true;
		let wire = "";
		const start = Date.now();
		const monotonic = performance.now();
		try {
			if ((await trusted()) && !stopped) wire = await sampleSocket(io);
		} catch {
			// Not configured, disconnected, or no longer readable. Never retain the previous observation.
		} finally {
			pending = false;
		}
		if (stopped) return;
		clearTimeout(expiry);
		const elapsed = Date.now() - start;
		const { badge, validMs } = decodeCredentialObservation(wire, elapsed < 0 ? elapsed : Math.max(elapsed, performance.now() - monotonic));
		publish(badge);
		if (validMs > 0) expiry = setTimeout(() => publish(UNKNOWN), validMs);
	}
	void poll();
	const refresh = setInterval(poll, INTERVAL);
	return () => {
		stopped = true;
		clearInterval(refresh);
		clearTimeout(expiry);
	};
}
