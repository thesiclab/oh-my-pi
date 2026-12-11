import * as path from "node:path";
import { isRecord, parseFrontmatter } from "@oh-my-pi/pi-utils";
import type { ContextFile } from "../../capability/context-file";
import type { MCPServer } from "../../capability/mcp";
import type { Skill } from "../../capability/skill";
import type { SlashCommand } from "../../capability/slash-command";
import type { LoadContext, LoadResult } from "../../capability/types";
import { createSourceMeta, expandEnvVarsDeep } from "../../discovery/helpers";
import { executablePolicy, productCliEntry } from "../../extensibility/executable-policy";
import { normalizeClaudeCodeToolName } from "../../tools/builtin-names";
import type { AgentDefinition } from "../../task/types";
import { modelSelector, serverReason, serversAt } from "./mappings";
import { activeScopes, digest, type Asset, type Level, sourceJson, sourceText } from "./store";

const provider = "claude-import";
export async function loadImportedAssets<T>(
	ctx: Pick<LoadContext, "cwd" | "agentDir">,
	kinds: Asset["kind"][],
	parse: (asset: Asset, content: string, level: Level) => T,
): Promise<LoadResult<T>> {
	const items: T[] = [];
	const warnings: string[] = [];
	if (!productCliEntry) return { items, warnings };
	for (const [level, s] of (await activeScopes(ctx.cwd, ctx.agentDir)).reverse())
		for (const a of s.assets) {
			if (!kinds.includes(a.kind)) continue;
			try {
				const content = await sourceText(a.file, a.kind === "memory" ? 25 * 1024 : undefined, a.kind === "memory");
				if (content === undefined || (a.hash && digest(content) !== a.hash)) {
					warnings.push(`Changed or missing Claude ${a.kind} at ${a.file}; re-sync the import.`);
					continue;
				}
				items.push(parse(a, content, level));
			} catch {
				warnings.push(`Cannot load imported ${a.kind} at ${a.file}; re-sync the import.`);
			}
		}
	return { items, warnings };
}
export const importedContext = (ctx: LoadContext) =>
	loadImportedAssets<ContextFile>(ctx, ["context", "memory"], (a, content, level) => ({
		path: a.file,
		content: a.kind === "memory" ? content.split("\n", 200).join("\n") : content,
		additive: true,
		level,
		_source: createSourceMeta(provider, a.file, level),
	}));
export const importedCommands = (ctx: LoadContext) =>
	loadImportedAssets<SlashCommand>(ctx, ["command"], (a, content, level) => ({
		name: a.name,
		path: a.file,
		content,
		level,
		_source: createSourceMeta(provider, a.file, level),
	}));
export const importedSkills = (ctx: LoadContext) =>
	loadImportedAssets<Skill>(ctx, ["skill"], (a, content, level) => {
		const { frontmatter, body } = parseFrontmatter(content);
		return {
			name: typeof frontmatter.name === "string" ? frontmatter.name : a.name,
			path: a.file,
			content: body,
			frontmatter,
			containRoot: path.dirname(a.file),
			level,
			_source: createSourceMeta(provider, a.file, level),
		};
	});
export const importedAgents = (cwd: string, agentDir: string) =>
	loadImportedAssets<AgentDefinition>({ cwd, agentDir }, ["agent"], (a, content, source) => {
		const { frontmatter: f, body } = parseFrontmatter(content);
		const tools =
			typeof f.tools === "string" ? f.tools.split(/\s*,\s*/) : Array.isArray(f.tools) ? f.tools : undefined;
		const model = modelSelector(f.model);
		return {
			name: String(f.name),
			description: String(f.description),
			systemPrompt: body,
			source,
			filePath: a.file,
			model: model ? [model] : undefined,
			tools: tools?.map(normalizeClaudeCodeToolName),
		};
	});
export async function importedServers(ctx: LoadContext): Promise<LoadResult<MCPServer>> {
	const items: MCPServer[] = [];
	const warnings: string[] = [];
	if (!productCliEntry) return { items, warnings };
	const scopes = await activeScopes(ctx.cwd, ctx.agentDir);
	if (!scopes.some(([, s]) => s.servers.length)) return { items, warnings };
	const project = (await sourceJson(path.join(ctx.cwd, ".mcp.json")))?.mcpServers;
	const projectServers = isRecord(project) ? project : {};
	const docs = new Map<string, Record<string, unknown> | undefined>();
	for (const [, s] of scopes.reverse())
		for (const ref of s.servers) {
			if (!ref.local && Object.hasOwn(projectServers, ref.name)) continue;
			if (!executablePolicy?.allows(ref.file, ctx.cwd, false)) continue;
			if (!docs.has(ref.file)) docs.set(ref.file, await sourceJson(ref.file));
			const server = serversAt(docs.get(ref.file) ?? {}, ctx.cwd, ref.local)[ref.name];
			if (!isRecord(server) || digest(JSON.stringify(server)) !== ref.hash || serverReason(server)) {
				warnings.push(`Changed MCP ${ref.name}; re-sync the import.`);
				continue;
			}
			const data = expandEnvVarsDeep(server);
			items.push({
				name: ref.name,
				transport: (data.type ?? "stdio") as MCPServer["transport"],
				command: data.command as string | undefined,
				args: data.args as string[] | undefined,
				env: data.env as Record<string, string> | undefined,
				url: data.url as string | undefined,
				headers: data.headers as Record<string, string> | undefined,
				_source: createSourceMeta(provider, ref.file, "user"),
			});
		}
	return { items, warnings };
}
