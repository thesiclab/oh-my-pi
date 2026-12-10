import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { type ImportWhere, planClaudeImport } from "../../src/trailcam/claude-import/plan";
import { activeScopes, combinedSettings, readReceipt, receiptFile } from "../../src/trailcam/claude-import/store";

let where: ImportWhere;
let root: string;
const src = path.resolve(import.meta.dir, "../../src/trailcam");
const secret = "synthetic-private-sentinel";
const agent =
	"---\nname: inspector\ndescription: Inspect a fixture\ntools: Grep, Glob\nmodel: inherit\n---\ninspect the fixture\n";
beforeEach(async () => {
	root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "trailcam-import-")));
	where = {
		home: path.join(root, "home"),
		cwd: path.join(root, "workspace"),
		agentDir: path.join(root, "home/.trailcam/agent"),
		env: {},
	};
	await fs.mkdir(where.cwd);
});
afterEach(async () => {
	await fs.rm(root, { recursive: true, force: true });
});
async function write(file: string, data: unknown) {
	await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
	await Bun.write(file, typeof data === "string" ? data : JSON.stringify(data));
}
const user = (file: string) => path.join(where.home, ".claude", file);
const project = (file: string) => path.join(where.cwd, ".claude", file);
const memory = () => user(`projects/${where.cwd.replace(/[^a-zA-Z0-9]/g, "-")}/memory/MEMORY.md`);
async function fixture() {
	await Promise.all([
		write(user("settings.json"), {
			model: "sonnet",
			env: {
				INPUT: `\${FROM_LAUNCH}`,
				PRIVATE: secret,
				FIXTURE_DIR: path.join(where.home, "data-fixture"),
			},
			hooks: {
				PreToolUse: [
					{
						matcher: "^Bash$",
						hooks: [
							{
								type: "command",
								command: `printf '%s:%s' "$INPUT" "$FIXTURE_DIR" >&2; exit 2; # ${secret}`,
							},
							{ type: "http", url: "https://example.invalid" },
						],
					},
				],
				Notification: [],
			},
			permissions: {
				allow: ["Bash", "Read", "WebSearch"],
				ask: ["Read(~/protected/**)"],
				deny: ["Edit"],
			},
			statusLine: { type: "command", command: secret },
			extraField: true,
		}),
		write(project("settings.json"), {
			model: "haiku",
			permissions: { deny: ["Bash(special:*)"] },
		}),
		write(project("settings.local.json"), { model: "opus" }),
		write(user("CLAUDE.md"), "User fixture context\n"),
		write(path.join(where.cwd, "CLAUDE.md"), "Project context\n"),
		write(user("commands/group/review.md"), "---\nargument-hint: input\n---\nInspect $ARGUMENTS"),
		write(project("commands/local.md"), "Local prompt"),
		write(user("agents/team/inspect.md"), agent),
		write(project("agents/local.md"), agent.replace("inspector", "local-inspector")),
		write(user("skills/catalog/SKILL.md"), "---\nname: catalog\ndescription: Offline fixture\n---\nskill body"),
		write(project("skills/local/SKILL.md"), "Local skill"),
		write(user("commands/shell.md"), "!`echo fixture`"),
		write(memory(), Array.from({ length: 210 }, (_, i) => `line ${i + 1}`).join("\n")),
		write(path.join(where.home, ".claude.json"), {
			mcpServers: {
				public: {
					type: "http",
					url: "https://example.invalid",
					headers: { Authorization: `Bearer \${FROM_LAUNCH}` },
				},
				private: { command: "unused", env: { TOKEN: secret } },
				shadow: { command: "user-command" },
			},
			projects: {
				[where.cwd]: {
					mcpServers: { local: { command: "local-command", args: [secret] } },
				},
			},
		}),
		write(path.join(where.cwd, ".mcp.json"), {
			mcpServers: { shadow: { command: "project-command" } },
		}),
	]);
}
test("a read-only preview distinguishes native assets, reviewed mappings and unsupported features without disclosing values", async () => {
	await fixture();
	const plan = await planClaudeImport(where);
	const text = plan.rows.join("\n");
	for (const part of [
		"tool_call",
		'matcher "^Bash$"',
		"Notification: unsupported",
		"only synchronous",
		"statusLine",
		"extraField",
		"grant would be broader",
		"suppress any imported blanket allow",
		"FROM_LAUNCH",
		"export it",
		"use environment references",
		"Claude shell substitution",
		"NATIVE project CLAUDE.md",
		project("commands/local.md"),
		project("skills/local/SKILL.md"),
		".mcp.json: MCP shadow",
		"MEMORY.md",
		".credentials.json",
	])
		expect(text).toContain(part);
	expect(text).not.toContain(secret);
	expect(await Bun.file(receiptFile(where.agentDir)).exists()).toBe(false);
	await plan.apply();
	const record = await readReceipt(where.agentDir);
	expect(JSON.stringify(record)).not.toContain(secret);
	expect(JSON.stringify(record)).not.toContain("data-fixture");
	expect(record.user?.hooks[0].env).toEqual([
		["INPUT", "FROM_LAUNCH"],
		["PRIVATE", "PRIVATE"],
		["FIXTURE_DIR", "FIXTURE_DIR", expect.any(String)],
	]);
	expect(record.user?.assets.map(a => a.name)).toEqual(["CLAUDE.md", "group:review", "team:inspect", "catalog"]);
	expect(record.projects[where.cwd].assets.map(a => a.kind)).toEqual(["agent", "memory"]);
	const settings = combinedSettings(await activeScopes(where.cwd, where.agentDir), {});
	expect(settings).toEqual({
		modelRoles: { default: "opus" },
		tools: {
			approval: { edit: "deny", web_search: "allow" },
			restrictedFolders: [path.join(where.home, "protected"), user(".credentials.json")],
		},
	});
	const native = combinedSettings(await activeScopes(where.cwd, where.agentDir), {
		modelRoles: { default: "native" },
		tools: { approval: { web_search: "deny" }, restrictedFolders: ["own"] },
	});
	expect(native).not.toHaveProperty("modelRoles");
	expect(native.tools).toMatchObject({ approval: { edit: "deny" } });
	expect((await fs.stat(receiptFile(where.agentDir))).mode & 0o777).toBe(0o600);
});
test("re-sync replaces removed mappings, stale previews cannot overwrite another project, and undo leaves native files alone", async () => {
	await fixture();
	const native = path.join(where.agentDir, "config.yml");
	await write(native, "modelRoles: {}\n");
	const first = await planClaudeImport(where);
	await first.apply();
	const file = receiptFile(where.agentDir);
	const before = await fs.stat(file);
	const repeat = await planClaudeImport(where);
	expect(repeat.changed).toBe(false);
	await repeat.apply();
	expect((await fs.stat(file)).mtimeMs).toBe(before.mtimeMs);
	await fs.rm(user("commands/group/review.md"));
	const stale = await planClaudeImport(where);
	expect(stale.rows.join("\n")).toContain("REMOVE user mapping: command");
	const other = { ...where, cwd: path.join(root, "other") };
	await fs.mkdir(other.cwd);
	await (await planClaudeImport(other)).apply();
	await expect(stale.apply()).rejects.toThrow("changed since preview");
	await (await planClaudeImport(where, true)).apply();
	expect((await readReceipt(where.agentDir)).projects[other.cwd]).toBeDefined();
	expect(await activeScopes(where.cwd, where.agentDir)).toEqual([]);
	await (await planClaudeImport(other, true)).apply();
	expect(await Bun.file(file).exists()).toBe(false);
	expect(await Bun.file(native).text()).toBe("modelRoles: {}\n");
	expect(await Bun.file(user("settings.json")).text()).toContain(secret);
});
test("disabled memory and invalid model do not create stale entries; parse failures never quote source", async () => {
	await write(memory(), secret);
	await write(user("settings.json"), {
		model: "unsupported-selector",
		autoMemoryEnabled: false,
	});
	await (await planClaudeImport(where)).apply();
	expect((await planClaudeImport(where)).changed).toBe(false);
	expect((await readReceipt(where.agentDir)).projects[where.cwd].assets).toEqual([]);
	await write(user("settings.json"), `{${secret}`);
	await expect(planClaudeImport(where)).rejects.toThrow(`Expected a JSON object: ${user("settings.json")}`);
});
test("runtime loads approved references only, bounds memory, and does not grant trust on re-sync", async () => {
	await fixture();
	await (await planClaudeImport(where)).apply();
	const run = Bun.spawn(
		[
			process.execPath,
			"--no-env-file",
			"--no-install",
			"-e",
			`
	import { enableTrailcam } from ${JSON.stringify(path.join(src, "policy.ts"))};
	import { editApprovals,fingerprint } from ${JSON.stringify(path.join(src, "trust-store.ts"))};
	import { importedHooks } from ${JSON.stringify(path.join(src, "claude-import/hooks.ts"))};
	import { importedServers,importedAgents,importedContext,importedSkills,importedCommands } from ${JSON.stringify(path.join(src, "claude-import/discovery.ts"))};
	import {Settings} from ${JSON.stringify(path.join(src, "../config/settings.ts"))};
	import {cfgToolsApproval,cfgToolsRestrictedFolders} from ${JSON.stringify(path.join(src, "../tools/settings.ts"))};
	enableTrailcam();const ctx=${JSON.stringify({ ...where, repoRoot: null })};const grants=()=>importedHooks(ctx.cwd,ctx.agentDir,process.env,()=>{});
	const settings=await Settings.loadIsolated({cwd:ctx.cwd,agentDir:ctx.agentDir});
	const effective=[settings.getModelRole("default"),cfgToolsApproval.get(settings)?.edit,cfgToolsRestrictedFolders.get(settings).includes(${JSON.stringify(user(".credentials.json"))})];
	const untrusted=[(await grants()).length,(await importedServers(ctx)).items.length];const files=[${JSON.stringify(user("settings.json"))},${JSON.stringify(path.join(where.home, ".claude.json"))}];await editApprovals(ctx.cwd,()=>files.map(path=>({path,...fingerprint(path)})));
	const hooks=await grants();const approvedHooks=hooks.length;const servers=(await importedServers(ctx)).items.map(s=>[s.name,s.headers?.Authorization]);
	const handlers=new Map();await hooks[0]({on:(name,fn)=>handlers.set(name,fn),logger:{info(){}},sendMessage(){}});
	const hookCtx={cwd:ctx.cwd,sessionManager:{getSessionId:()=>"fixture",getBranch:()=>[],getSessionFile:()=>undefined}};
	const invoke=toolName=>handlers.get("tool_call")({toolName,toolCallId:"fixture",input:{}},hookCtx);
	const matches=[await invoke("read"),await invoke("bash")];
	const assets=[(await importedAgents(ctx.cwd,ctx.agentDir)).items.map(a=>[a.name,a.tools]),(await importedCommands(ctx)).items.map(c=>c.name),(await importedSkills(ctx)).items.map(s=>s.name),(await importedContext(ctx)).items.map(c=>c.content.split("\\n").at(-1))];
	await Bun.write(files[0],"{}");await Bun.write(files[1],"{}");console.log(JSON.stringify({untrusted,approvedHooks,matches,servers,assets,effective,revoked:[(await grants()).length,(await importedServers(ctx)).items.length]}));`,
		],
		{
			cwd: where.cwd,
			env: {
				PATH: process.env.PATH,
				HOME: where.home,
				USERPROFILE: where.home,
				FROM_LAUNCH: "fixture-launch-value",
			},
			stdout: "pipe",
			stderr: "pipe",
		},
	);
	const [out, err, status] = await Promise.all([run.stdout.text(), run.stderr.text(), run.exited]);
	expect(status, err).toBe(0);
	expect(JSON.parse(out)).toEqual({
		untrusted: [0, 0],
		approvedHooks: 1,
		effective: ["opus", "deny", true],
		matches: [
			null,
			{
				block: true,
				reason: `fixture-launch-value:${path.join(where.home, "data-fixture")}`,
			},
		],
		servers: [
			["local", null],
			["public", "Bearer fixture-launch-value"],
		],
		assets: [
			[
				["local-inspector", ["grep", "glob"]],
				["inspector", ["grep", "glob"]],
			],
			["group:review"],
			["catalog"],
			["line 200", ""],
		],
		revoked: [0, 0],
	});
});

test("the CLI previews without a terminal, refuses piped confirmation, and leaves the profile untouched", async () => {
	await write(user("settings.json"), {
		model: "haiku",
		env: { PRIVATE: secret },
	});
	const args = [
		process.execPath,
		"--no-env-file",
		"--no-install",
		path.join(src, "../trailcam-entry.ts"),
		"import",
		"claude-code",
	];
	const env = {
		HOME: where.home,
		USERPROFILE: where.home,
		PATH: process.env.PATH,
		PI_CONFIG_DIR: ".trailcam",
		PI_BUNDLED: "true",
	};
	for (const dry of [true, false]) {
		const proc = Bun.spawn(dry ? [...args, "--dry-run"] : args, {
			cwd: where.cwd,
			env,
			stdin: Buffer.from("y\n"),
			stdout: "pipe",
			stderr: "pipe",
		});
		const [out, err, code] = await Promise.all([proc.stdout.text(), proc.stderr.text(), proc.exited]);
		expect(code, err).toBe(dry ? 0 : 1);
		expect(out).toContain("modelRoles.default: haiku");
		expect(out + err).not.toContain(secret);
		if (!dry) expect(err).toContain("Run in a terminal");
		expect(await Bun.file(receiptFile(where.agentDir)).exists()).toBe(false);
	}
});

test.skipIf(process.platform === "win32")(
	"first-run review requires a second affirmative answer to apply",
	async () => {
		await write(user("settings.json"), { model: "opus" });
		const env = {
			HOME: where.home,
			USERPROFILE: where.home,
			PATH: process.env.PATH,
			PI_CONFIG_DIR: ".trailcam",
			PI_BUNDLED: "true",
		};
		const program = `import {initializeTrailcamHome} from ${JSON.stringify(path.join(src, "import-omp.ts"))};await initializeTrailcamHome(true)`;
		for (const yes of [false, true]) {
			let out = "",
				step = 0;
			await using tty = new Bun.Terminal({
				cols: 120,
				rows: 30,
				data(terminal, chunk) {
					out += new TextDecoder().decode(chunk);
					if (step === 0 && out.includes("Review your Claude Code setup")) {
						step++;
						terminal.write("y\n");
					}
					if (step === 1 && out.includes("Apply this plan?")) {
						step++;
						terminal.write(yes ? "y\n" : "n\n");
					}
				},
			});
			const child = Bun.spawn([process.execPath, "--no-env-file", "--no-install", "-e", program], {
				cwd: where.cwd,
				env,
				terminal: tty,
				timeout: 3000,
			});
			expect(await child.exited, out).toBe(0);
			expect(step).toBe(2);
			expect(out.indexOf("modelRoles.default: opus")).toBeLessThan(out.indexOf("Apply this plan?"));
			expect(await Bun.file(receiptFile(where.agentDir)).exists()).toBe(yes);
			if (!yes) await fs.rmdir(path.join(where.home, ".trailcam"));
		}
	},
);

test("rejects a checkout-local receipt or a project-controlled memory override when external reads are blocked", async () => {
	await expect(planClaudeImport({ ...where, agentDir: path.join(where.cwd, "profile") })).rejects.toThrow(
		"outside the project",
	);
	const notes = path.join(where.home, "private");
	await write(path.join(notes, "MEMORY.md"), secret);
	await write(project("settings.json"), {
		autoMemoryDirectory: notes,
		permissions: { blockReadsOutsideWorkingDirectories: true },
	});
	const plan = await planClaudeImport(where);
	expect(plan.rows.join("\n")).toContain("SKIP project-selected auto memory");
	await plan.apply();
	expect((await readReceipt(where.agentDir)).projects[where.cwd].assets).toEqual([]);
});
