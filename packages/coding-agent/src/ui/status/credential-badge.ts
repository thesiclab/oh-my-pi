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
	// setTimeout cannot represent a larger duration. Item 17 chooses the TTL.
	if (!Number.isSafeInteger(sample.valid_for_ms) || sample.valid_for_ms > 0x7fffffff) return unavailable;
	const validMs = sample.valid_for_ms - elapsedMs;
	if (validMs <= 0) return unavailable;
	if (sample.mode === "locked" && sample.seconds_left == null) return { badge: LOCKED, validMs };
	if (sample.mode !== "active" || !Number.isFinite(sample.seconds_left) || sample.seconds_left > 86400)
		return unavailable;
	const remainingMs = sample.seconds_left * 1000 - elapsedMs;
	if (remainingMs <= 0) return unavailable;
	return {
		badge: { kind: "active", secondsLeft: Math.ceil(remainingMs / 1000) },
		validMs: Math.min(validMs, remainingMs),
	};
}

/** A bounded, receive-only exchange. A partial response, timeout or disconnect isn't evidence of a lock. */
function sampleSocket(io: BadgeIO, trusted: () => Promise<boolean>): Promise<string> {
	const { promise, resolve } = Promise.withResolvers<string>();
	let socket: Socket | undefined;
	let done = false;
	let text = "";
	const finish = (result: string) => {
		if (done) return;
		done = true;
		clearTimeout(timer);
		socket?.destroy();
		resolve(result);
	};
	const timer = setTimeout(() => finish(""), TIMEOUT);
	void trusted()
		.then(ok => {
			if (done) return;
			if (!ok) return finish("");
			socket = io.connect();
			socket.on("data", (chunk: Buffer) => {
				if (text.length + chunk.length > 256) finish("");
				else text += chunk.toString("latin1");
			});
			socket.once("end", () => finish(text));
			socket.once("error", () => finish(""));
		})
		.catch(() => finish(""));
	return promise;
}

/** The system manager owns every tested path. The alternate I/O is a test seam, not a setting. */
export function watchCredentialBadge(onChange: (badge: CredentialBadge) => void, io: BadgeIO = SYSTEM): () => void {
	let current: CredentialBadge | undefined;
	let stopped = false;
	let misses = 0;
	let expired = true;
	let refresh: NodeJS.Timeout | undefined;
	let expiry: NodeJS.Timeout | undefined;
	function publish(next: CredentialBadge) {
		if (stopped) return;
		if (
			next.kind === current?.kind &&
			(next.kind !== "active" || (current.kind === "active" && current.secondsLeft === next.secondsLeft))
		)
			return;
		current = next;
		onChange(next);
	}
	publish(UNKNOWN);
	if (process.platform !== "linux" || !process.getgid) return () => {};
	const gid = process.getgid();
	async function trusted() {
		for (const path of ANCESTORS) {
			const dir = await io.inspect(path);
			if (!dir.isDirectory() || dir.uid !== 0 || dir.mode & 0o022) return false;
		}
		const node = await io.inspect(ENDPOINT);
		return (
			!stopped &&
			gid !== 0 &&
			node.isSocket() &&
			node.uid === 0 &&
			node.gid === gid &&
			(node.mode & 0o7777) === 0o660
		);
	}
	async function poll() {
		if (stopped) return;
		const start = Date.now();
		const monotonic = performance.now();
		const wire = await sampleSocket(io, trusted);
		if (stopped) return;
		const elapsed = Date.now() - start;
		const { badge, validMs } = decodeCredentialObservation(
			wire,
			elapsed < 0 ? elapsed : Math.max(elapsed, performance.now() - monotonic),
		);
		let nextPoll = INTERVAL;
		if (badge.kind !== "unknown") {
			clearTimeout(expiry);
			expired = false;
			misses = 0;
			publish(badge);
			if (stopped) return;
			// Refresh early for older readers with TTLs near the poll interval.
			nextPoll = Math.min(INTERVAL, Math.max(TIMEOUT, validMs / 2));
			expiry = setTimeout(() => {
				expired = true;
				// Never display an expired active lease. A locked snapshot is
				// replaced by unknown only when refreshes have also failed.
				if (badge.kind === "active" || misses >= 2) publish(UNKNOWN);
			}, validMs);
		} else if (++misses >= 2 && expired) {
			publish(UNKNOWN);
		}
		if (!stopped) refresh = setTimeout(poll, nextPoll);
	}
	void poll();
	return () => {
		stopped = true;
		clearTimeout(refresh);
		clearTimeout(expiry);
	};
}
