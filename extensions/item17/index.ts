import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { runGuard } from "./guard";
import { approvalsText, monitor, type Queue } from "./indicator";

interface Site {
	indicator: string;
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
			!path.isAbsolute(s.indicator) ||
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
const parkedRe = /([A-Za-z0-9_.:\/-]{1,120}): (window|touch) required; (https:\/\/[^\s"'<>]{1,200}\/r\/q\d{14}-[0-9a-f]{8})/;

/** Plain words for a tool result the gate parked, or undefined. Only links on the configured origin count. */
export function parkedNote(text: string, origin: string): string | undefined {
	const m = parkedRe.exec(text);
	if (!m) return;
	const [, row, tier, link] = m;
	if (!link.startsWith(`${origin}/r/`)) return;
	const how = tier === "window" ? "open the approval window" : "approve this one request (one touch)";
	return `Item 17: this call is waiting for approval (${row}, ${tier}). The operator needs to ${how} at ${link}, then the call can be run again. Do not retry another way.`;
}

export default function item17(pi: ExtensionAPI) {
	const site = loadSite();
	let stop: (() => void) | undefined;
	let queue: Queue | undefined;
	async function start(ctx: ExtensionContext) {
		stop?.();
		if (ctx.agent.kind !== "main" || ctx.mode !== "tui" || !ctx.hasUI) return;
		const config = await site;
		if (!config) {
			ctx.ui.notify(badConfig, "error");
			return;
		}
		stop = monitor(config.indicator, config.approvalOrigin, ctx.ui, async url => {
			const launcher = Bun.spawn([...config.openPage, url], {
				cwd: os.homedir(),
				stdin: "ignore",
				stdout: "ignore",
				stderr: "ignore",
			});
			if ((await launcher.exited) !== 0) throw new Error("Approval page did not open");
		}, q => {
			queue = q;
		});
	}
	pi.registerCommand("approvals", {
		description: "List Item 17 requests waiting for approval and the window state",
		handler: async (_args, ctx) => {
			ctx.ui.notify(approvalsText(queue), queue && queue.count > 0 ? "warning" : "info");
		},
	});
	pi.on("tool_result", async event => {
		const config = await site;
		if (!config) return;
		const text = event.content.map(c => (c.type === "text" ? c.text : "")).join("\n");
		const note = parkedNote(text, config.approvalOrigin);
		if (!note) return;
		return { content: [...event.content, { type: "text", text: note }] };
	});
	pi.on("session_start", (_event, ctx) => start(ctx));
	pi.on("session_switch", (_event, ctx) => start(ctx));
	pi.on("session_shutdown", () => stop?.());
	pi.on("tool_call", async (event, ctx) => {
		const config = await site;
		if (!config) return { block: true, reason: badConfig };
		let name = names.get(event.toolName) ?? event.toolName;
		if (name.startsWith("mcp__")) {
			const tool = pi.getAllTools().find(t => t.name === name);
			if (tool?.mcpServerName && tool.mcpToolName) name = `mcp__${tool.mcpServerName}__${tool.mcpToolName}`;
		}
		const fileTool = name === "Edit" || name === "Write" || name === "Read";
		const paths = fileTool ? event.getApprovalTargets?.() : undefined;
		if ((name === "Edit" || name === "Write") && !paths?.length)
			return { block: true, reason: "Item 17 could not identify the write targets." };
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
