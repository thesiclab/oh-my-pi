import * as fs from "node:fs/promises";
import * as path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";

const cli = path.resolve(import.meta.dir, "../../src/cli.ts");
let home: string;

beforeEach(async () => {
	home = await fs.mkdtemp(path.join(process.cwd(), ".trailcam-cli-test-"));
});

afterEach(async () => {
	await fs.rm(home, { recursive: true, force: true });
});

async function run(args: string[], overrides: Record<string, string> = {}) {
	const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", cli, ...args], {
		cwd: home,
		env: {
			PATH: process.env.PATH,
			HOME: home,
			USERPROFILE: home,
			XDG_CACHE_HOME: path.join(home, "cache"),
			XDG_DATA_HOME: path.join(home, "data"),
			XDG_STATE_HOME: path.join(home, "state"),
			...overrides,
		},
		stdin: "ignore",
		stdout: "pipe",
		stderr: "pipe",
		timeout: 5000,
	});
	const [stdout, stderr, status] = await Promise.all([child.stdout.text(), child.stderr.text(), child.exited]);
	return { stdout, stderr, status };
}

test("the source CLI identifies itself as Trailcam", async () => {
	const result = await run(["--version"]);
	expect(result).toMatchObject({ status: 0, stderr: "", stdout: expect.stringMatching(/^trailcam\/\d/) });
});

test("the actual source entry routes import-omp dry run to the overridden home", async () => {
	await Bun.write(path.join(home, ".omp", "agent", "auth.json"), "fixture credential");
	const result = await run(["import-omp", "--dry-run"], { PI_CONFIG_DIR: ".alternate" });
	expect(result).toMatchObject({ status: 0, stderr: "" });
	expect(result.stdout).toContain(JSON.stringify(path.join(home, ".alternate")));
	expect(result.stdout).toContain(`copy ${JSON.stringify(path.join("agent", "auth.json"))}`);
	expect(result.stdout).not.toContain("fixture credential");
	await expect(fs.lstat(path.join(home, ".trailcam"))).rejects.toMatchObject({ code: "ENOENT" });
	await expect(fs.lstat(path.join(home, ".alternate"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("a dry run without an OMP home reports the error without creating a Trailcam home", async () => {
	const result = await run(["import-omp", "--dry-run"]);
	expect(result).toMatchObject({ status: 1, stdout: "", stderr: "Import failed: No OMP home found at ~/.omp.\n" });
	await expect(fs.lstat(path.join(home, ".trailcam"))).rejects.toMatchObject({ code: "ENOENT" });
});

test("self-update and update --check give the Trailcam npm command without requesting release metadata", async () => {
	let requests = 0;
	using server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		fetch() {
			requests++;
			return new Response(null, { status: 500 });
		},
	});
	const overrides = { PI_BUILD_URL: server.url.href, npm_config_registry: server.url.href };
	for (const flags of [[], ["--check"]]) {
		const result = await run(["update", ...flags], overrides);
		expect(result).toMatchObject({ status: 0, stderr: "" });
		expect(result.stdout).toContain("update with: npm i -g trailcam");
	}
	expect(requests).toBe(0);
});
