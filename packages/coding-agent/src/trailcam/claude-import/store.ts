import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { getAgentDir, isEnoent, isRecord } from "@oh-my-pi/pi-utils";
import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { writeFileAtomically } from "../../utils/atomic-file";
import { isProjectPath } from "../trust-store";

export type Level = "user" | "project";
export type Decision = "allow" | "prompt" | "deny";
export interface Asset {
	kind: "context" | "command" | "agent" | "skill" | "memory";
	file: string;
	name: string;
	hash?: string;
}
export interface HookRef {
	event: string;
	group: number;
	index: number;
	hash: string;
}
export interface HookSource {
	file: string;
	hooks: HookRef[];
	env: [name: string, launchName: string, directoryHash?: string][];
}
export interface ServerRef {
	file: string;
	name: string;
	local: boolean;
	hash: string;
}
export interface Scope {
	assets: Asset[];
	hooks: HookSource[];
	servers: ServerRef[];
	approval: Record<string, Decision>;
	withhold: string[];
	restricted: string[];
	model?: string;
	disableHooks?: boolean;
}
export function scope(): Scope {
	return {
		assets: [],
		hooks: [],
		servers: [],
		approval: {},
		withhold: [],
		restricted: [],
	};
}
export interface Receipt {
	version: 1;
	user?: Scope;
	projects: Record<string, Scope>;
}
export const digest = (value: string): string => new Bun.CryptoHasher("sha256").update(value).digest("hex");
export const receiptFile = (agentDir: string): string => path.join(agentDir, "claude-code-import.json");

/** Never follow source aliases, block on a FIFO, or parse an error containing source text. */
export async function sourceText(file: string, max = 16 * 1024 * 1024, prefix = false): Promise<string | undefined> {
	try {
		if ((await fs.realpath(file)) !== file) throw new Error(`Symlink not imported: ${file}`);
		const f = await fs.open(file, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
		try {
			const stat = await f.stat();
			if (!stat.isFile() || stat.nlink !== 1) throw new Error(`Not a single regular file: ${file}`);
			if (stat.size > max && !prefix) throw new Error(`Import source exceeds size limit: ${file}`);
			if (prefix) {
				const b = Buffer.alloc(Math.min(max, stat.size));
				const { bytesRead } = await f.read(b);
				return b.toString("utf8", 0, bytesRead);
			}
			return await f.readFile("utf8");
		} finally {
			await f.close();
		}
	} catch (error) {
		if (isEnoent(error)) return;
		throw error;
	}
}
export async function sourceJson(file: string): Promise<Record<string, unknown> | undefined> {
	const text = await sourceText(file);
	if (text === undefined) return;
	try {
		const data: unknown = JSON.parse(text);
		if (isRecord(data)) return data;
	} catch {
		/* Never expose JSON.parse's source excerpt. */
	}
	throw new Error(`Expected a JSON object: ${file}`);
}
async function privateImportDir(agentDir: string): Promise<void> {
	const stat = await fs.lstat(agentDir);
	if (
		!stat.isDirectory() ||
		(await fs.realpath(agentDir)) !== agentDir ||
		(process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0))
	) {
		throw new Error("Import requires a private, non-linked Trailcam profile directory.");
	}
}
export async function readReceipt(agentDir: string, cwd?: string): Promise<Receipt> {
	const file = receiptFile(agentDir);
	const stat = await fs.lstat(file).catch(error => {
		if (!isEnoent(error)) throw error;
	});
	if (!stat) return { version: 1, projects: {} };
	if (cwd && isProjectPath(file, file, cwd)) throw new Error("Import receipts must be outside the project.");
	await privateImportDir(agentDir);
	if (process.platform !== "win32" && (stat.uid !== process.getuid?.() || (stat.mode & 0o022) !== 0))
		throw new Error("Import receipt must be owned by you and not writable by others.");
	const data = await sourceJson(file);
	if (!data) throw new Error("Import receipt disappeared; retry.");
	if (data.version !== 1 || !isRecord(data.projects))
		throw new Error("Invalid Claude Code import receipt; it was not changed.");
	return data as unknown as Receipt;
}
export async function activeScopes(cwd: string, agentDir = getAgentDir()): Promise<[Level, Scope][]> {
	const receipt = await readReceipt(agentDir, cwd);
	const result: [Level, Scope][] = [];
	if (receipt.user) result.push(["user", receipt.user]);
	const entry = receipt.projects[path.resolve(cwd)];
	if (entry) result.push(["project", entry]);
	return result;
}
export async function saveReceipt(agentDir: string, before: Receipt, after: Receipt): Promise<void> {
	if (Bun.deepEquals(before, after)) return;
	await fs.mkdir(agentDir, { recursive: true, mode: 0o700 });
	await privateImportDir(agentDir);
	const file = receiptFile(agentDir);
	await withFileLock(file, async () => {
		if (!Bun.deepEquals(await readReceipt(agentDir), before))
			throw new Error("Import receipt changed since preview; plan again.");
		if (!after.user && !Object.keys(after.projects).length) await fs.unlink(file);
		else await writeFileAtomically(file, `${JSON.stringify(after, null, 2)}\n`);
	});
}
export function combinedSettings(scopes: [Level, Scope][], native: Record<string, unknown>): Record<string, unknown> {
	if (!scopes.length) return {};
	const approval: Record<string, Decision> = {};
	const blocked = new Set<string>();
	const restricted = new Set<string>();
	let model: string | undefined;
	for (const [, s] of scopes) {
		if (s.model) model = s.model;
		for (const tool of s.withhold) blocked.add(tool);
		for (const [tool, value] of Object.entries(s.approval)) {
			if (approval[tool] !== "deny" && (value !== "allow" || !approval[tool])) approval[tool] = value;
		}
		for (const file of s.restricted) restricted.add(file);
	}
	for (const tool of blocked) if (approval[tool] === "allow") delete approval[tool];
	const tools = isRecord(native.tools) ? native.tools : {};
	if (isRecord(tools.approval)) for (const key of Object.keys(tools.approval)) delete approval[key];
	if (Array.isArray(tools.restrictedFolders))
		for (const file of tools.restrictedFolders) if (typeof file === "string") restricted.add(file);
	return {
		...(model && !(isRecord(native.modelRoles) && native.modelRoles.default)
			? { modelRoles: { default: model } }
			: {}),
		tools: {
			approval,
			...(restricted.size ? { restrictedFolders: [...restricted] } : {}),
		},
	};
}
