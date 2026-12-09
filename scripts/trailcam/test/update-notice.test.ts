import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { version as installed } from "../../../trailcam.version.json" with { type: "json" };
import { checkTrailcamUpdate } from "../../../packages/coding-agent/src/trailcam/update-notice";

const oneDay = 86_400_000;
const nextVersion = `${Number(installed.split(".")[0]) + 1}.0.0`;
const notice = `Trailcam ${nextVersion} is out: run trailcam update`;
const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function fixture() {
	const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "trailcam-test-"));
	dirs.push(configDir);
	let locked = false;
	return {
		configDir,
		interactive: true,
		enabled: true,
		env: {},
		startupComplete: () => false,
		tryLock: () => {
			if (locked) return null;
			locked = true;
			return {
				release() {
					locked = false;
				},
			};
		},
		async writeState(file: string, content: string) {
			await Bun.write(file, content);
		},
	};
}

test.each([
	["non-interactive launch", { interactive: false }],
	["config opt-out", { enabled: false }],
	["env opt-out", { env: { TRAILCAM_NO_UPDATE_CHECK: "1" } }],
	["CI", { env: { CI: "" } }],
] as const)("%s neither contacts npm nor records an attempt", async (_label, override) => {
	const opts = await fixture();
	let requests = 0;
	const request = async () => {
		requests++;
		return Response.json({ version: nextVersion });
	};
	expect(await checkTrailcamUpdate({ ...opts, ...override, request })).toBeUndefined();
	expect(requests).toBe(0);
	expect(await fs.readdir(opts.configDir)).toEqual([]);
});

test.each([
	["newer", nextVersion, notice],
	["older", "0.0.0", undefined],
	["equal precedence", `${installed}+build`, undefined],
	["prerelease of the installed version", `${installed}-rc.1`, undefined],
	["invalid registry version", "999.0.0\nuntrusted text", undefined],
] as const)("%s version has the expected notice", async (_label, version, expected) => {
	const opts = await fixture();
	const request = async (url: string, init: RequestInit) => {
		expect(url).toBe("https://registry.npmjs.org/trailcam/latest");
		expect(init.redirect).toBe("error");
		return Response.json({ version });
	};
	expect(await checkTrailcamUpdate({ ...opts, request })).toBe(expected);
});

test("offline failure is silent and still starts the 24-hour interval", async () => {
	const opts = await fixture();
	let now = 10 * oneDay;
	let requests = 0;
	const check = () =>
		checkTrailcamUpdate({
			...opts,
			now: () => now,
			request: async () => {
				requests++;
				throw new TypeError("offline");
			},
		});
	expect(await check()).toBeUndefined();
	now += oneDay - 1;
	expect(await check()).toBeUndefined();
	expect(requests).toBe(1);
	now++;
	expect(await check()).toBeUndefined();
	expect(requests).toBe(2);
});

test("aborts a stalled registry response and remains silent", async () => {
	const opts = await fixture();
	let reason: unknown;
	const result = await checkTrailcamUpdate({
		...opts,
		request: async (_url, init) => {
			const signal = init.signal;
			if (!signal) throw new Error("Registry request has no timeout signal");
			const pending = Promise.withResolvers<Response>();
			signal.addEventListener("abort", () => {
				reason = signal.reason;
				pending.reject(reason);
			});
			return pending.promise;
		},
	});
	expect(result).toBeUndefined();
	expect(reason).toMatchObject({ name: "TimeoutError" });
}, 4_000);

test("a late result is delivered once on the next launch, without another request", async () => {
	const opts = await fixture();
	const requested = Promise.withResolvers<void>();
	const pending = Promise.withResolvers<Response>();
	let ready = false;
	let requests = 0;
	const request = () => {
		requests++;
		requested.resolve();
		return pending.promise;
	};
	const check = (startupComplete: () => boolean) => checkTrailcamUpdate({ ...opts, startupComplete, request });
	const initial = check(() => ready);
	await requested.promise;
	ready = true;
	expect(await check(() => false)).toBeUndefined(); // A concurrent launch cannot claim the interval.
	pending.resolve(Response.json({ version: nextVersion }));
	expect(await initial).toBeUndefined();
	expect(await check(() => true)).toBe(notice);
	expect(await check(() => true)).toBeUndefined();
	expect(requests).toBe(1);
});
