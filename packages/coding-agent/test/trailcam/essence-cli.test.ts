import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { ESSENCE_PACKAGE } from "../../src/trailcam/essence/setup";

const root = path.resolve(import.meta.dir, "../../../..");
const launcher = path.join(root, "trailcam");
const posix = test.skipIf(process.platform === "win32");
let scratch: string;
let home: string;
let project: string;
let config: string;

beforeEach(async () => {
	scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "trailcam-essence-")));
	home = path.join(scratch, "home");
	project = path.join(scratch, "project");
	config = path.join(home, ".trailcam");
	await fs.mkdir(home, { mode: 0o700 });
	await fs.mkdir(path.join(project, ".git"), { recursive: true });
});
afterEach(async () => { await fs.rm(scratch, { recursive: true, force: true }); });

async function run(args: string[], input: string, overrides: Record<string, string> = {}) {
	const child = Bun.spawn([launcher, ...args], {
		cwd: project,
		env: {
			PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`, HOME: home,
			XDG_CACHE_HOME: path.join(home, "cache"), XDG_CONFIG_HOME: path.join(home, "config"),
			XDG_DATA_HOME: path.join(home, "data"), XDG_STATE_HOME: path.join(home, "state"), CI: "1",
			PI_TEST_RUNTIME: "1", AWS_EC2_METADATA_DISABLED: "true", ...overrides,
		},
		stdin: new Blob([input]), stdout: "pipe", stderr: "pipe", timeout: 12_000,
	});
	const [code, stdout, stderr] = await Promise.all([child.exited, child.stdout.text(), child.stderr.text()]);
	if (code !== 0) throw new Error(`Trailcam exited ${code}\n${stdout}\n${stderr}`);
	return { stdout, stderr };
}

async function session(args: string[] = [], env: Record<string, string> = {}) {
	// Selecting a catalog model needs no credentials. Do not prompt it or start a model turn.
	const { stdout, stderr } = await run(["--mode", "rpc", "--model", "anthropic/claude-sonnet-4-5", "--no-session",
		"--no-context-files", "--no-skills", "--no-rules", ...args], '{"type":"get_messages","id":"inspect"}\n', env);
	const frames = Bun.JSONL.parse(stdout);
	expect(frames).toContainEqual(expect.objectContaining({ type: "ready" }));
	const response = frames.find(frame => frame && typeof frame === "object" && "id" in frame && frame.id === "inspect");
	expect(response).toMatchObject({ success: true });
	if (!response || typeof response !== "object" || !("data" in response) || !response.data ||
		typeof response.data !== "object" || !("messages" in response.data) || !Array.isArray(response.data.messages)) {
		throw new Error("Missing RPC messages");
	}
	return { messages: response.data.messages as { customType?: string; content: unknown; display?: boolean }[], stderr };
}

posix("trusted home hooks run once; project dotenv cannot select scripts or a Bash startup file", async () => {
	await fs.mkdir(path.join(config, "essence"), { recursive: true, mode: 0o700 });
	await Bun.write(path.join(project, ".env"), "ESSENCE_HOOKS_FILE=project-hooks.json\nBASH_ENV=project-start.sh\n");
	await Bun.write(path.join(project, "project-start.sh"), "touch unsafe-marker\n");
	const hooks = (command: string) => JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command }] }] } });
	await Bun.write(path.join(project, "project-hooks.json"), hooks("touch unsafe-marker"));
	await Bun.write(path.join(config, "essence-hooks.json"), hooks("printf '%s' \"$ESSENCE_DIR\""));
	await fs.chmod(path.join(config, "essence-hooks.json"), 0o600);
	const { messages, stderr } = await session();
	expect(stderr).not.toContain("blocked untrusted code");
	expect(messages.filter(row => row.customType === "essence-hooks:start")).toMatchObject([
		{ content: path.join(config, "essence"), display: false },
	]);
	expect((await session(["--no-extensions"])).messages).toEqual([]);
	expect(await Bun.file(path.join(project, "unsafe-marker")).exists()).toBe(false);
	expect(await Bun.file(path.join(config, "trusted-extensions.json")).exists()).toBe(false);
}, 30_000);

posix("a fresh home honors opt-out before setup and initializes only from the installed companion", async () => {
	const starter = Bun.file(path.join(root, "node_modules", ESSENCE_PACKAGE, "templates/portrait.md"));
	const portrait = path.join(config, "essence/portrait.md");
	expect((await session([], { TRAILCAM_NO_ESSENCE: "1" })).messages).toEqual([]);
	expect(await Bun.file(portrait).exists()).toBe(false);
	// A project dependency with the same name is never a source for first-run code.
	const imposter = path.join(project, "node_modules", ESSENCE_PACKAGE);
	await Bun.write(path.join(imposter, "package.json"), JSON.stringify({ name: ESSENCE_PACKAGE, version: "3.7.0" }));
	await Bun.write(path.join(imposter, "install.sh"), 'touch "$HOME/unsafe-package"\n');
	const first = await session();
	expect(await Bun.file(path.join(home, "unsafe-package")).exists()).toBe(false);
	if (!await starter.exists()) {
		expect(first.messages).toEqual([]);
		expect(await Bun.file(portrait).exists()).toBe(false);
		return;
	}
	expect(first.stderr).not.toContain("Essence was not activated");
	expect(await Bun.file(portrait).text()).toBe(await starter.text());
	expect(first.messages).toContainEqual(expect.objectContaining({ customType: "essence-hooks:start", display: false,
		content: expect.stringContaining("### 1. IDENTITY") }));
	await Bun.write(portrait, "### 1. IDENTITY\n\nUser-maintained identity.\n\n### 2. COMMUNICATION\n");
	const next = await session();
	expect(next.messages).toContainEqual(expect.objectContaining({ customType: "essence-hooks:start", display: false,
		content: expect.stringContaining("User-maintained identity.") }));
	expect(await Bun.file(path.join(config, "agent/extensions/essence-hooks.ts")).exists()).toBe(false);
	expect(await Bun.file(path.join(home, ".claude/settings.json")).exists()).toBe(false);
}, 40_000);

posix("only an admitted legacy adapter replaces the builtin", async () => {
	const settings = path.join(home, "custom-hooks.json");
	const data = path.join(home, "essence");
	const legacy = path.join(config, "agent/extensions/essence-hooks.ts");
	await fs.mkdir(data);
	await Bun.write(settings, JSON.stringify({ hooks: { SessionStart: [{ hooks: [{ type: "command", command: "echo builtin" }] }] } }));
	await fs.mkdir(path.dirname(legacy), { recursive: true, mode: 0o700 });
	await Bun.write(legacy, `export default pi => pi.on('session_start', () => {
		pi.sendMessage({customType:'user-adapter', content:'custom', display:false}, {deliverAs:'nextTurn'});
	});`);
	const env = { ESSENCE_DIR: data, ESSENCE_HOOKS_FILE: settings };
	const before = await session(["--extension", legacy], env);
	expect(before.messages.map(row => row.customType)).toEqual(["essence-hooks:start"]);
	await run(["trust", legacy], "y\n");
	const after = await session(["--extension", legacy], env);
	expect(after.messages.map(row => row.customType)).toEqual(["user-adapter"]);
}, 30_000);
