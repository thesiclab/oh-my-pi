import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { TRAILCAM_HOME } from "./environment";
import { isSemver, TRAILCAM_PACKAGE, TRAILCAM_VERSION } from "./version";

export const TRAILCAM_REGISTRY = "https://registry.npmjs.org";
const CHECK_INTERVAL_MS = 86_400_000;
const REQUEST_TIMEOUT_MS = 1_500;

type RegistryRequest = (url: string, init: RequestInit) => Promise<Response>;

export async function fetchTrailcamVersion(request: RegistryRequest = fetch): Promise<string> {
	const response = await request(`${TRAILCAM_REGISTRY}/${TRAILCAM_PACKAGE.replace("/", "%2F")}/latest`, {
		credentials: "omit",
		redirect: "error",
		signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
	});
	if (!response.ok) throw new Error(`Trailcam registry returned HTTP ${response.status}`);
	const manifest: unknown = await response.json();
	if (!manifest || typeof manifest !== "object" || !("version" in manifest) || !isSemver(manifest.version)) {
		throw new Error("Trailcam registry returned an invalid version");
	}
	return manifest.version;
}

export function trailcamUpdateMessage(version: string): string | undefined {
	if (Bun.semver.order(version, TRAILCAM_VERSION) > 0) return `Trailcam ${version} is out: run trailcam update`;
}

interface CheckOptions {
	interactive: boolean;
	enabled: boolean;
	startupComplete: () => boolean;
	tryLock: (file: string) => { release(): void } | null;
	writeState: (file: string, content: string) => Promise<void>;
	configDir?: string;
	env?: NodeJS.ProcessEnv;
	now?: () => number;
	request?: RegistryRequest;
}

interface CheckState {
	lastAttempt?: number;
	pending?: string;
}

/** Deliver an early or queued notice; persist late results for the next launch. */
export async function checkTrailcamUpdate({
	interactive,
	enabled,
	startupComplete,
	tryLock,
	writeState,
	configDir = path.join(os.homedir(), TRAILCAM_HOME),
	env = process.env,
	now = Date.now,
	request = fetch,
}: CheckOptions): Promise<string | undefined> {
	if (!interactive || !enabled || env.CI !== undefined || env.TRAILCAM_NO_UPDATE_CHECK === "1") return;

	try {
		await fs.mkdir(configDir, { recursive: true, mode: 0o700 });
		const statePath = path.join(configDir, "update-check.json");
		const lock = tryLock(statePath);
		if (!lock) return;
		try {
			let state: CheckState;
			try {
				state = (await Bun.file(statePath).json()) ?? {};
			} catch (error) {
				if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) return;
				state = {};
			}
			const { lastAttempt, pending } = state;
			if (isSemver(pending)) {
				await writeState(statePath, JSON.stringify({ lastAttempt }));
				const notice = trailcamUpdateMessage(pending);
				if (notice) return notice;
			}
			const attemptedAt = now();
			if (
				typeof lastAttempt === "number" &&
				Number.isFinite(lastAttempt) &&
				attemptedAt - lastAttempt < CHECK_INTERVAL_MS
			) {
				return;
			}

			// Record attempts before fetching so an outage or another launch cannot bypass the interval.
			await writeState(statePath, JSON.stringify({ lastAttempt: attemptedAt }));
			const version = await fetchTrailcamVersion(request);
			const notice = trailcamUpdateMessage(version);
			if (!notice || !startupComplete()) return notice;
			await writeState(statePath, JSON.stringify({ lastAttempt: attemptedAt, pending: version }));
		} finally {
			lock.release();
		}
	} catch {
		// The notice must not interrupt a session on an offline or unwritable system.
	}
}
