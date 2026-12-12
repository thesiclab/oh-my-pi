import { expect, it } from "bun:test";
import { chmod, mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	type CredentialBadge,
	decodeCredentialObservation,
	formatCredentialBadge,
	watchCredentialBadge,
} from "../../../src/ui/status/credential-badge";
import { fixtureBadgeIO } from "../../fixtures/badge-io";

it("keeps status readable without color and applies green or rainbow only to verified modes", () => {
	const active = { kind: "active", secondsLeft: 65 } as const;
	expect(formatCredentialBadge(active, false)).toBe("🫈 Sas Mode 0h02m left");
	expect(formatCredentialBadge({ kind: "active", secondsLeft: 82_951 }, false)).toBe("🫈 Sas Mode 23h03m left");
	expect(formatCredentialBadge({ kind: "active", secondsLeft: 3_600 }, false)).toBe("🫈 Sas Mode 1h00m left");
	const rainbow = formatCredentialBadge(active, true);
	expect(Bun.stripANSI(rainbow)).toBe(formatCredentialBadge(active, false));
	expect(new Set(rainbow.match(/\x1b\[[0-9;]+m/g)).size).toBeGreaterThan(3);
	expect(formatCredentialBadge({ kind: "locked" }, true)).toBe("\x1b[32m🫈 Credentials locked\x1b[39m");
	expect(formatCredentialBadge({ kind: "locked" }, false)).toBe("🫈 Credentials locked");
	expect(formatCredentialBadge({ kind: "unknown" }, true)).toBe("Status unavailable");
});

it("accounts for transit time and never reports expiry or stale verification as a confirmed lock", () => {
	const sample = '{"mode":"active","seconds_left":1.01,"valid_for_ms":160}';
	expect(decodeCredentialObservation(sample, 100)).toEqual({ badge: { kind: "active", secondsLeft: 1 }, validMs: 60 });
	for (const wire of [
		sample,
		'{"mode":"locked","valid_for_ms":100}',
		'{"mode":"active","seconds_left":0.12,"valid_for_ms":500}',
	]) {
		expect(decodeCredentialObservation(wire, 170).badge.kind).toBe("unknown");
	}
	for (const wire of [
		"{}",
		"\u001b[32m",
		'{"mode":"active","seconds_left":65}',
		'{"mode":"active","seconds_left":"65","valid_for_ms":500}',
		'{"mode":"locked","seconds_left":12,"valid_for_ms":500}',
	]) {
		expect(decodeCredentialObservation(wire, 0).badge.kind).toBe("unknown");
	}
	expect(decodeCredentialObservation('{"mode":"locked"}', 300).badge.kind).toBe("unknown");
});

it.skipIf(process.platform !== "linux")(
	"replaces an active lease on early lock, expiry and loss of verification",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "badge-"));
		const path = join(dir, "status.sock");
		let reply = '{"mode":"locked","valid_for_ms":3000}';
		const server = createServer(socket => socket.end(reply));
		const listening = Promise.withResolvers<void>();
		server.once("error", listening.reject).listen(path, listening.resolve);
		let stop: (() => void) | undefined;
		try {
			await listening.promise;
			await chmod(path, 0o660);
			let latest: CredentialBadge;
			let changed = Promise.withResolvers<void>();
			stop = watchCredentialBadge(badge => {
				latest = badge;
				changed.resolve();
				changed = Promise.withResolvers<void>();
			}, fixtureBadgeIO(path));
			const expectLatest = async (kind: CredentialBadge["kind"]) => {
				if (latest.kind !== kind) await changed.promise;
				expect(latest.kind).toBe(kind);
			};
			await expectLatest("locked");
			reply = '{"mode":"active","seconds_left":90,"valid_for_ms":3000}';
			await expectLatest("active");
			reply = '{"mode":"locked","valid_for_ms":3000}';
			await expectLatest("locked");
			reply = '{"mode":"active","seconds_left":0.25,"valid_for_ms":3000}';
			await expectLatest("active");
			reply = ""; // The authority does not renew this short lease.
			await expectLatest("unknown");
			reply = '{"mode":"active","seconds_left":90,"valid_for_ms":3000}';
			await expectLatest("active");
			await chmod(dir, 0o777);
			await expectLatest("unknown");
		} finally {
			stop?.();
			server.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
	8000,
);

it.skipIf(process.platform !== "linux")(
	"keeps 999 ms reports across one miss but expires a report if refreshes keep failing",
	async () => {
		const dir = await mkdtemp(join(tmpdir(), "badge-"));
		const path = join(dir, "status.sock");
		const replies = [
			'{"mode":"locked","valid_for_ms":999}',
			'{"mode":"locked","valid_for_ms":999}',
			"",
			'{"mode":"active","seconds_left":60,"valid_for_ms":999}',
		];
		const server = createServer(socket => socket.end(replies.shift() ?? ""));
		const listening = Promise.withResolvers<void>();
		server.once("error", listening.reject).listen(path, listening.resolve);
		let stop: (() => void) | undefined;
		try {
			await listening.promise;
			await chmod(path, 0o660);
			const modes: CredentialBadge["kind"][] = [];
			const expired = Promise.withResolvers<void>();
			stop = watchCredentialBadge(badge => {
				modes.push(badge.kind);
				if (badge.kind === "unknown" && modes.includes("active")) expired.resolve();
			}, fixtureBadgeIO(path));
			await expired.promise;
			expect(modes).toEqual(["unknown", "locked", "active", "unknown"]);
		} finally {
			stop?.();
			server.close();
			await rm(dir, { recursive: true, force: true });
		}
	},
	6000,
);
