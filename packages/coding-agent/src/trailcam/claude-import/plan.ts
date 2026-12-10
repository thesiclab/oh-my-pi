import { isProjectPath } from "../trust-store";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as vcs from "@oh-my-pi/pi-natives/vcs";
import { getAgentDir, isEnoent, isRecord, parseFrontmatter, sanitizeText } from "@oh-my-pi/pi-utils";
import { resolveClaudePaths } from "../../config/claude-paths";
import { mapSettings, modelSelector, serverReason, serversAt, type Note } from "./mappings";
import {
	type Asset,
	digest,
	readReceipt,
	receiptFile,
	saveReceipt,
	scope,
	type Scope,
	sourceJson,
	sourceText,
} from "./store";

export interface ImportWhere {
	cwd: string;
	home: string;
	agentDir: string;
	env: Readonly<NodeJS.ProcessEnv>;
}
export const importWhere = (cwd = process.cwd()): ImportWhere => ({
	cwd: path.resolve(cwd),
	home: os.homedir(),
	agentDir: getAgentDir(),
	env: process.env,
});

const assetFields = {
	agent: ["name", "description", "tools", "model"],
	command: ["description", "argument-hint"],
	skill: ["name", "description", "disable-model-invocation", "license", "compatibility", "metadata"],
};
const agentTools = ["Bash", "Glob", "Grep", "Write", "Edit", "WebSearch", "AskUserQuestion"];
export function assetIssue(kind: keyof typeof assetFields, text: string): string | undefined {
	try {
		const { frontmatter: f, body } = parseFrontmatter(text, {
			level: "fatal",
			rawKeys: true,
		});
		const unknown = Object.keys(f).filter(k => !assetFields[kind].includes(k));
		if (unknown.length) return `unsupported frontmatter: ${unknown.join(", ")}`;
		if (/!`|^\s*!```/m.test(body)) return "Claude shell substitution";
		if (kind === "agent") {
			if (typeof f.name !== "string" || typeof f.description !== "string") return "missing name/description";
			if (
				f.tools !== undefined &&
				!(typeof f.tools === "string" ? f.tools.split(/\s*,\s*/) : Array.isArray(f.tools) ? f.tools : [null]).every(
					t => agentTools.includes(t),
				)
			)
				return "tool allowlist has no exact equivalent";
			if (f.model !== undefined && f.model !== "inherit" && !modelSelector(f.model))
				return "unsupported agent model";
		}
		if (kind === "skill" && f.name !== undefined && (typeof f.name !== "string" || /[\\/]/.test(f.name)))
			return "invalid skill name";
	} catch {
		return "invalid frontmatter";
	}
}
async function files(
	dir: string,
	note: Note,
	walk: (name: string, directory: boolean) => Promise<void>,
): Promise<void> {
	try {
		if ((await fs.realpath(dir)) !== dir) {
			note(`SKIP ${dir}: symlinked directory`);
			return;
		}
		const entries = await fs.readdir(dir, { withFileTypes: true });
		entries.sort((a, b) => a.name.localeCompare(b.name));
		for (const e of entries) {
			if (e.isSymbolicLink()) note(`SKIP ${path.join(dir, e.name)}: symbolic link`);
			else if (e.isDirectory() || e.isFile()) await walk(e.name, e.isDirectory());
		}
	} catch (e) {
		if (!isEnoent(e)) throw e;
	}
}
async function assets(root: string, s: Scope, project: boolean, note: Note): Promise<void> {
	async function asset(kind: Asset["kind"], file: string, name: string) {
		let stat;
		try {
			stat = await fs.lstat(file);
		} catch (e) {
			if (isEnoent(e)) return;
			throw e;
		}
		if (!stat.isFile() || stat.nlink !== 1 || (await fs.realpath(file)) !== file) {
			note(`SKIP ${file}: not a regular non-linked source`);
			return;
		}
		if (project && kind !== "agent") {
			note(`NATIVE ${file}: already discoverable when its provider is enabled`);
			return;
		}
		let hash: string | undefined;
		if (kind === "agent" || kind === "command" || kind === "skill") {
			const text = await sourceText(file);
			if (text === undefined) return;
			const issue = assetIssue(kind, text);
			if (issue) {
				note(`SKIP ${file}: ${issue}`);
				return;
			}
			hash = digest(text);
		}
		s.assets.push({ kind, file, name, ...(hash ? { hash } : {}) });
		note(`${file} → ${kind} ${name} (reference only)`);
	}
	await asset("context", path.join(root, "CLAUDE.md"), "CLAUDE.md");
	for (const [kind, folder] of [
		["command", "commands"],
		["agent", "agents"],
	] as const) {
		const base = path.join(root, folder);
		async function walk(dir: string): Promise<void> {
			await files(dir, note, async (name, directory) => {
				const file = path.join(dir, name);
				if (directory) await walk(file);
				else if (name.endsWith(".md"))
					await asset(kind, file, path.relative(base, file).slice(0, -3).split(path.sep).join(":"));
			});
		}
		await walk(base);
	}
	await files(path.join(root, "skills"), note, async (name, dir) => {
		if (dir) await asset("skill", path.join(root, "skills", name, "SKILL.md"), name);
	});
}
function entries(s: Scope | undefined): string[] {
	return s
		? [
				...s.assets.map(a => `${a.kind} ${a.file}`),
				...s.hooks.flatMap(h => [
					...h.hooks.map(r => `${h.file}: ${r.event}[${r.group}].hooks[${r.index}]`),
					...h.env.map(([name]) => `${h.file}: env.${name}`),
				]),
				...s.servers.map(x => `MCP ${x.name} (${x.file})`),
				...Object.keys(s.approval).map(k => `tools.approval.${k}`),
				...s.withhold.map(k => `suppress blanket ${k} grant`),
				...(s.disableHooks !== undefined ? ["disableAllHooks"] : []),
				...s.restricted.map(k => `restricted ${k}`),
				...(s.model ? ["modelRoles.default"] : []),
			]
		: [];
}
export async function planClaudeImport(where: ImportWhere, undo = false) {
	const { cwd, home, agentDir, env } = where;
	const { configDir, configFile } = resolveClaudePaths(home, env);
	// No profile supplied by a checkout may persist operator decisions.
	if (
		isProjectPath(receiptFile(agentDir), receiptFile(agentDir), cwd) ||
		agentDir === configDir ||
		agentDir.startsWith(configDir + path.sep)
	)
		throw new Error("Choose a Trailcam profile outside the project and Claude Code configuration.");
	const before = await readReceipt(agentDir, cwd);
	const after = structuredClone(before);
	const rows: string[] = [];
	const note: Note = text => {
		rows.push(sanitizeText(text).replace(/[\r\n\t]/g, " "));
	};
	const user = scope(),
		project = scope();
	if (!undo) {
		let memoryEnabled = true;
		let memoryFromProject = false;
		let blockExternalReads = false;
		let memoryDirectory: unknown;
		async function settings(s: Scope, file: string) {
			const data = await sourceJson(file);
			if (!data) return;
			mapSettings(s, data, file, row => note(`${file}: ${row}`), home, cwd);
			if (typeof data.autoMemoryEnabled === "boolean") memoryEnabled = data.autoMemoryEnabled;
			if (Object.hasOwn(data, "autoMemoryDirectory")) {
				memoryDirectory = data.autoMemoryDirectory;
				memoryFromProject = s === project;
			}
			if (isRecord(data.permissions) && typeof data.permissions.blockReadsOutsideWorkingDirectories === "boolean")
				blockExternalReads = data.permissions.blockReadsOutsideWorkingDirectories;
		}
		await settings(user, path.join(configDir, "settings.json"));
		await assets(configDir, user, false, note);
		const info = vcs.gitInfo(cwd);
		const primary =
			info && path.basename(info.commonDir) === ".git" ? path.dirname(info.commonDir) : (info?.repoRoot ?? cwd);
		if (path.join(cwd, ".claude") !== configDir) {
			const root = path.join(cwd, ".claude");
			await settings(project, path.join(root, "settings.json"));
			await settings(project, path.join(root, "settings.local.json"));
			if (primary !== cwd && primary !== home && process.platform !== "win32")
				await settings(project, path.join(primary, ".claude", "settings.local.json"));
			await assets(root, project, true, note);
		}
		if (
			await fs.lstat(path.join(cwd, "CLAUDE.md")).catch(e => {
				if (!isEnoent(e)) throw e;
			})
		)
			note("NATIVE project CLAUDE.md: native context-file discovery");
		const memoryKey =
			(env.CLAUDE_CONFIG_DIR && env.CLAUDE_CODE_PROJECT_DIR_NAME) || primary.replace(/[^a-zA-Z0-9]/g, "-");
		let dir: string | undefined;
		if (memoryDirectory === undefined && !/[\\/]/.test(memoryKey) && memoryKey !== "." && memoryKey !== "..")
			dir = path.join(configDir, "projects", memoryKey, "memory");
		else if (
			typeof memoryDirectory === "string" &&
			(path.isAbsolute(memoryDirectory) || memoryDirectory.startsWith("~/"))
		)
			dir = path.resolve(
				memoryDirectory.startsWith("~/") ? path.join(home, memoryDirectory.slice(2)) : memoryDirectory,
			);
		if (!memoryEnabled || env.CLAUDE_CODE_DISABLE_AUTO_MEMORY === "1") note("SKIP memory: auto memory disabled");
		else if (memoryFromProject && blockExternalReads)
			note("SKIP project-selected auto memory: Claude restricts external reads");
		else if (dir) {
			const file = path.join(dir, "MEMORY.md");
			const stat = await fs.lstat(file).catch(error => {
				if (!isEnoent(error)) throw error;
			});
			if (stat && (!stat.isFile() || stat.nlink !== 1 || (await fs.realpath(file)) !== file))
				note(`SKIP ${file}: not a regular non-linked source`);
			else if (stat) {
				project.assets.push({ kind: "memory", file, name: "MEMORY.md" });
				note(`${file} → startup context (first 200 lines / 25 KiB); topics stay in place`);
			}
		} else note("SKIP memory: unsupported directory override");
		const userDoc = await sourceJson(configFile);
		const rootMcp = path.join(cwd, ".mcp.json");
		const projectDoc = await sourceJson(rootMcp);
		const projectServers = isRecord(projectDoc?.mcpServers) ? projectDoc.mcpServers : {};
		if (projectDoc && !isRecord(projectDoc.mcpServers)) note(`SKIP ${rootMcp}: expected mcpServers object`);
		for (const [local, s] of [
			[false, user],
			[true, project],
		] as const) {
			if (!userDoc) continue;
			for (const [name, definition] of Object.entries(serversAt(userDoc, cwd, local))) {
				const reason = serverReason(definition);
				if (reason) {
					note(`SKIP ${configFile} MCP ${name}: ${reason}`);
					continue;
				}
				s.servers.push({
					file: configFile,
					name,
					local,
					hash: digest(JSON.stringify(definition)),
				});
				note(`${local ? "local" : "user"} MCP ${name} → reference in ${configFile}; separate trust required`);
			}
		}
		for (const [name, definition] of Object.entries(projectServers)) {
			note(`NATIVE ${rootMcp}: MCP ${name}; existing project discovery and trust apply`);
			const reason = serverReason(definition);
			if (reason) note(`REVIEW ${rootMcp}: MCP ${name}: ${reason}; native configuration was not modified`);
		}
		const cred = path.join(configDir, ".credentials.json");
		if (!user.restricted.includes(cred)) user.restricted.push(cred);
		note(`SUGGEST tools.restrictedFolders: ${cred} (included on confirmation; file never opened)`);
		after.user = user;
		after.projects[cwd] = project;
	} else {
		delete after.user;
		delete after.projects[cwd];
	}
	for (const [level, old, next] of [
		["user", before.user, after.user],
		["project", before.projects[cwd], after.projects[cwd]],
	] as const) {
		const keep = new Set(entries(next));
		for (const key of entries(old)) if (!keep.has(key)) note(`REMOVE ${level} mapping: ${key}`);
	}
	const changed = !Bun.deepEquals(before, after);
	note(
		changed
			? `WRITE reviewed import record: ${receiptFile(agentDir)} (no change to Claude Code or native configuration)`
			: "No changes.",
	);
	return { rows, changed, apply: () => saveReceipt(agentDir, before, after) };
}
