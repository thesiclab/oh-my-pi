import { isIP } from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext, KeyId } from "@oh-my-pi/pi-coding-agent";
import { runGuard } from "./guard";
import { approvalsText, monitor, operatorApi, type OperatorMonitor } from "./indicator";

interface Site {
	windowShortcut?: KeyId;
	approvalAddress?: string;
	approvalOrigin: string;
	openPage: string[];
	guard: string[];
}

function argv(value: unknown): value is string[] {
	return (
		Array.isArray(value) && value.length > 0 && value.every(v => typeof v === "string") && path.isAbsolute(value[0])
	);
}

async function loadSite(): Promise<Site | undefined> {
	try {
		const s = await Bun.file(path.join(import.meta.dir, "site.json")).json();
		const url = new URL(s.approvalOrigin);
		if (
			url.protocol !== "https:" ||
			url.origin !== s.approvalOrigin ||
			(s.approvalAddress !== undefined && (typeof s.approvalAddress !== "string" || !isIP(s.approvalAddress))) ||
			(s.windowShortcut !== undefined && (typeof s.windowShortcut !== "string" ||
				!/^(?:(?:alt|ctrl|shift)\+){1,3}[a-z0-9]$/.test(s.windowShortcut))) ||
			!argv(s.openPage) ||
			!argv(s.guard)
		)
			return;
		return s;
	} catch {
		return;
	}
}

const names = new Map(
	Object.entries({
		bash: "Bash",
		read: "Read",
		write: "Write",
		edit: "Edit",
		apply_patch: "Edit",
		grep: "Grep",
		glob: "Glob",
		task: "Task",
	}),
);
const badConfig = "Item 17: configure site.json in the trusted extension directory. Tool calls are blocked.";

// The gate answers a parked call with HTTP 423 "<row>: <tier> required; <origin>/r/<request id>".
const parkedRe = /([A-Za-z0-9_.:-]{1,120}): (window|touch) (?:approval )?required; (\S{1,240})\/r\/(q\d{14}-[0-9a-f]{8})(?![0-9A-Za-z_/-])/;

/**
 * Plain words for a tool result the gate parked, or undefined. The link must sit on the configured origin and the
 * request must be one the adapter lists as waiting, so tool output cannot invent an approval to chase. The
 * note rebuilds the link from the origin and the id instead of echoing the text.
 */
export function parkedNote(text: string, origin: string, waiting: ReadonlySet<string>): string | undefined {
	const m = parkedRe.exec(text);
	if (!m) return;
	const [, row, tier, prefix, id] = m;
	if (prefix !== origin || !waiting.has(id)) return;
	const link = `${origin}/r/${id}${tier === "touch" ? "#touch" : ""}`;
	const how = tier === "window" ? "review this request" : "approve this one request (one touch)";
	return `Item 17: this call is waiting for approval (${row}, ${tier}). The operator needs to ${how} at ${link}, then the call can be run again. Do not retry another way.`;
}

/**
 * The files the guard must see for one call. A Read list executes every member while its approval key names one, so
 * every member is checked; a URL-addressed write (conflict://, including the bulk form) can change files the guard
 * never sees, so it is refused.
 */
export function guardTargets(
	name: string,
	input: Record<string, unknown>,
	approvalTargets: (() => readonly string[] | undefined) | undefined,
): { paths: string[] } | { block: string } {
	const write = name === "Edit" || name === "Write";
	if (!write && name !== "Read") return { paths: [] };
	const raw = typeof input.path === "string" ? input.path : undefined;
	if (write && raw?.includes("://"))
		return { block: "Item 17 cannot check which files a URL-addressed write changes; write the file by path." };
	const targets = approvalTargets?.() ?? [];
	if (write && !targets.length) return { block: "Item 17 could not identify the write targets." };
	const members = name === "Read" && raw?.includes(";") ? raw.split(";").map(m => m.trim()).filter(Boolean) : [];
	return { paths: [...new Set([...targets, ...members])] };
}

export default async function item17(pi: ExtensionAPI) {
	const config = await loadSite();
	let operator: OperatorMonitor | undefined;
	function start(ctx: ExtensionContext) {
		operator?.stop();
		operator = undefined;
		if (ctx.agent.kind !== "main" || ctx.mode !== "tui" || !ctx.hasUI) return;
		if (!config) {
			ctx.ui.notify(badConfig, "error");
			return;
		}
		operator = monitor(config.approvalOrigin, ctx.ui, async url => {
			const launcher = Bun.spawn([...config.openPage, url], {
				cwd: os.homedir(), stdin: "ignore", stdout: "ignore", stderr: "ignore",
			});
			if ((await launcher.exited) !== 0) throw new Error("Approval page did not open");
		}, (origin, route, signal) => operatorApi(origin, route, signal, config.approvalAddress));
	}
	pi.registerShortcut(config?.windowShortcut ?? "ctrl+alt+w", {
		description: "Request an Item 17 approval window",
		handler: ctx => {
			if (ctx.agent.kind === "main" && ctx.mode === "tui" && ctx.hasUI) return operator?.requestWindow();
		},
	});
	pi.registerCommand("approvals", {
		description: "List waiting Item 17 requests or review one by ID",
		handler: async (args, ctx) => {
			const q = operator?.queue.current;
			const id = args.trim();
			if (id && q?.reviews.some(r => r.id === id)) {
				operator?.queue.prefer(id);
				operator?.queue.update(q);
				return;
			}
			ctx.ui.notify(config ? approvalsText(q, config.approvalOrigin) : badConfig, q?.reviews.length ? "warning" : "info");
		},
	});
	pi.on("tool_result", async event => {
		// Only a failed MCP call can be a gate refusal; command and file output never is.
		if (!event.isError || !event.toolName.startsWith("mcp__")) return;
		const queue = operator?.queue.current;
		if (!config || !queue || Date.now() / 1000 - queue.at > 60) return;
		const text = event.content.map(c => (c.type === "text" ? c.text : "")).join("\n");
		const waiting = new Set(queue.reviews.map(r => r.id));
		const note = parkedNote(text, config.approvalOrigin, waiting);
		if (!note) return;
		return { content: [...event.content, { type: "text", text: note }] };
	});
	pi.on("session_start", (_event, ctx) => start(ctx));
	pi.on("session_switch", (_event, ctx) => start(ctx));
	pi.on("session_shutdown", () => {
		operator?.stop();
		operator = undefined;
	});
	pi.on("tool_call", async (event, ctx) => {
		if (!config) return { block: true, reason: badConfig };
		let name = names.get(event.toolName) ?? event.toolName;
		if (name.startsWith("mcp__")) {
			const tool = pi.getAllTools().find(t => t.name === name);
			if (tool?.mcpServerName && tool.mcpToolName) name = `mcp__${tool.mcpServerName}__${tool.mcpToolName}`;
		}
		const plan = guardTargets(name, event.input as Record<string, unknown>, event.getApprovalTargets);
		if ("block" in plan) return { block: true, reason: plan.block };
		const paths = plan.paths;
		const deadline = AbortSignal.timeout(5000);
		try {
			for (const file of paths?.length ? paths : [undefined]) {
				const reason = await runGuard(
					config.guard,
					ctx.cwd,
					{
						cwd: ctx.cwd,
						session_id: ctx.sessionManager.getSessionId(),
						hook_event_name: "PreToolUse",
						tool_name: name,
						tool_input: file ? { ...event.input, file_path: file } : event.input,
						tool_use_id: event.toolCallId,
					},
					deadline,
				);
				if (reason) return { block: true, reason };
			}
		} catch {
			return { block: true, reason: "Item 17 could not run the configured guard." };
		}
	});
}
