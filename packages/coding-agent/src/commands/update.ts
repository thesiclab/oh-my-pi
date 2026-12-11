import type * as SqliteLocks from "@oh-my-pi/pi-natives/sqlite-locks";
import { Command, Flags } from "@oh-my-pi/pi-utils/cli";
import { $which } from "@oh-my-pi/pi-utils/which";
import { updateHelp as commandHelp } from "../cli/command-help";
import type * as PluginCli from "../cli/plugin-cli";
import { fetchTrailcamVersion, TRAILCAM_REGISTRY, trailcamUpdateMessage } from "../trailcam/update-notice";
import { TRAILCAM_PACKAGE } from "../trailcam/version";
import type * as ThemeService from "../ui/theme/service";

export default class Update extends Command {
	static description = commandHelp.description;
	static flags = {
		force: Flags.boolean({ char: "f", description: "Force update", default: false }),
		check: Flags.boolean({ char: "c", description: "Check for updates without installing", default: false }),
		plugins: Flags.boolean({ char: "l", description: "Update installed plugins", default: false }),
	};

	static examples = ["trailcam update", "trailcam update --check", "trailcam update --plugins --check"];

	async run(): Promise<void> {
		const { flags } = await this.parse(Update);
		if (flags.plugins) {
			const { installSqliteLockShim }: typeof SqliteLocks = require("@oh-my-pi/pi-natives/sqlite-locks");
			installSqliteLockShim();
			// The package exports utils/* for import only; require() cannot resolve it (Trailcam #23 follow-up).
			const { installGlobalProxyFetch } = await import("@oh-my-pi/pi-ai/utils/proxy");
			installGlobalProxyFetch();
			const { initTheme }: typeof ThemeService = require("../ui/theme/service");
			initTheme();
			const { runPluginCommand }: typeof PluginCli = require("../cli/plugin-cli");
			await runPluginCommand({ action: "upgrade", args: [], flags: flags.check ? { dryRun: true } : {} });
			return;
		}

		try {
			if (flags.check) {
				const latest = await fetchTrailcamVersion();
				process.stdout.write(`${trailcamUpdateMessage(latest) ?? "No newer Trailcam release."}\n`);
				return;
			}

			const npm = $which("npm");
			if (!npm) throw new Error("npm not found in PATH; install npm to update Trailcam.");
			// npm prefers a configured `@scope:registry` over `--registry`, so pin both to the registry `--check` reads.
			const scope = TRAILCAM_PACKAGE.slice(0, TRAILCAM_PACKAGE.indexOf("/"));
			const args = [
				npm,
				"install",
				"--global",
				`${TRAILCAM_PACKAGE}@latest`,
				`--registry=${TRAILCAM_REGISTRY}`,
				`--${scope}:registry=${TRAILCAM_REGISTRY}`,
			];
			if (flags.force) args.push("--force");
			const child = Bun.spawn(args, { stdin: "inherit", stdout: "inherit", stderr: "inherit" });
			process.exitCode = await child.exited;
		} catch (error) {
			process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
			process.exitCode = 1;
		}
	}
}
