import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { runGuard } from "./guard";
import { monitor } from "./indicator";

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

export default function item17(pi: ExtensionAPI) {
	const site = loadSite();
	let stop: (() => void) | undefined;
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
		});
	}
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
