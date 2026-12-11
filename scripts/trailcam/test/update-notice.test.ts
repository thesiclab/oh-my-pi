import { afterEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { checkTrailcamUpdate, fetchTrailcamVersion } from "../../../packages/coding-agent/src/trailcam/update-notice";
import { version as installed } from "../../../trailcam.version.json" with { type: "json" };

const day = 86_400_000;
const newer = `${Number(installed.split(".")[0]) + 1}.0.0`;
const notice = `Trailcam ${newer} is out: run trailcam update`;
const dirs: string[] = [];

afterEach(async () => {
	await Promise.all(dirs.splice(0).map(dir => fs.rm(dir, { recursive: true, force: true })));
});

async function fixture() {
	const configDir = await fs.mkdtemp(path.join(os.tmpdir(), "trailcam-update-"));
	dirs.push(configDir);
	let locked = false;
	return {
		configDir,
		interactive: true,
		enabled: true,
		env: {},
		startupComplete: () => false,
		tryLock() {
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
	["non-terminal launch", { interactive: false }],
	["setting disabled", { enabled: false }],
	["environment opt-out", { env: { TRAILCAM_NO_UPDATE_CHECK: "1" } }],
	["CI", { env: { CI: "" } }],
] as const)("%s does not request metadata or write update state", async (_label, options) => {
	const state = await fixture();
	let requests = 0;
	const request = async () => {
		requests++;
		return Response.json({ version: newer });
	};
	expect(await checkTrailcamUpdate({ ...state, ...options, request })).toBeUndefined();
	expect(requests).toBe(0);
	expect(await fs.readdir(state.configDir)).toEqual([]);
});

test("requests only the public latest endpoint and disallows credentials and redirects", async () => {
	await fetchTrailcamVersion(async (url, init) => {
		expect(url).toBe("https://registry.npmjs.org/@thesiclab%2Ftrailcam/latest");
		expect(init).toMatchObject({ credentials: "omit", redirect: "error" });
		expect(init.method ?? "GET").toBe("GET");
		expect(init.headers).toBeUndefined();
		return Response.json({ version: newer });
	});
});

test.each([
	[newer, notice],
	["0.0.0", undefined],
	[`${installed}+build`, undefined],
	[`${installed}-rc.1`, undefined],
	["999.0.0\nuntrusted text", undefined],
] as const)("registry version %j yields the expected startup notice", async (version, expected) => {
	const options = await fixture();
	expect(await checkTrailcamUpdate({ ...options, request: async () => Response.json({ version }) })).toBe(expected);
});

test("an offline failure reserves the next 24 hours without showing a notice", async () => {
	const options = await fixture();
	let now = 10 * day;
	let requests = 0;
	const launch = () =>
		checkTrailcamUpdate({
			...options,
			now: () => now,
			request: async () => {
				requests++;
				throw new Error("offline");
			},
		});
	expect(await launch()).toBeUndefined();
	now += day - 1;
	expect(await launch()).toBeUndefined();
	expect(requests).toBe(1);
	now++;
	expect(await launch()).toBeUndefined();
	expect(requests).toBe(2);
});

test("a stalled registry request times out", async () => {
	await expect(
		fetchTrailcamVersion(async (_url, { signal }) => {
			const response = Promise.withResolvers<Response>();
			if (!signal) throw new Error("No request deadline");
			signal.addEventListener("abort", () => response.reject(signal.reason), { once: true });
			return response.promise;
		}),
	).rejects.toMatchObject({ name: "TimeoutError" });
}, 4_000);

test("a late release is delivered once at the next launch without another request", async () => {
	const options = await fixture();
	const requested = Promise.withResolvers<void>();
	const response = Promise.withResolvers<Response>();
	let startupComplete = false;
	let requests = 0;
	const launch = () =>
		checkTrailcamUpdate({
			...options,
			startupComplete: () => startupComplete,
			request: () => {
				requests++;
				requested.resolve();
				return response.promise;
			},
		});
	const first = launch();
	await requested.promise;
	startupComplete = true;
	expect(await launch()).toBeUndefined();
	response.resolve(Response.json({ version: newer }));
	expect(await first).toBeUndefined();
	expect(await launch()).toBe(notice);
	expect(await launch()).toBeUndefined();
	expect(requests).toBe(1);
});
