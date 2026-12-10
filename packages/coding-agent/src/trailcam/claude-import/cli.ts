import { confirmImport } from "../import-confirm";
import { importWhere, planClaudeImport } from "./plan";

export async function runClaudeImport(dryRun = false, undo = false): Promise<void> {
	const plan = await planClaudeImport(importWhere(), undo);
	process.stdout.write(
		`Claude Code ${undo ? "undo" : "import"} plan (user + current project):\n${plan.rows.join("\n")}\n`,
	);
	if (dryRun || !plan.changed) return;
	if (!process.stdin.isTTY || !process.stdout.isTTY) {
		process.stderr.write("Nothing changed. Run in a terminal to review and confirm.\n");
		process.exitCode = 1;
		return;
	}
	if (await confirmImport("Apply this plan? [y/N] ", false)) {
		await plan.apply();
		process.stdout.write("Applied. Restart Trailcam; hooks and MCP still require separate trust approval.\n");
	}
}
