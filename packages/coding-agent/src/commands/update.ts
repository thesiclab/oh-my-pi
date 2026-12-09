import type * as Proxy from "@oh-my-pi/pi-ai/utils/proxy";
import type * as SqliteLocks from "@oh-my-pi/pi-natives/sqlite-locks";
import { Command, Flags } from "@oh-my-pi/pi-utils/cli";
import { updateHelp as commandHelp } from "../cli/command-help";
import type * as PluginCli from "../cli/plugin-cli";
import { CliUsageError } from "../cli/usage-error";
import { UPDATE_MESSAGE } from "../trailcam/environment";
import type * as ThemeService from "../ui/theme/service";

export default class Update extends Command {
	static description = commandHelp.description;
	static flags = {
		force: Flags.boolean({ char: "f", description: "Force update", default: false }),
		check: Flags.boolean({ char: "c", description: "Check for updates without installing", default: false }),
		plugins: Flags.boolean({ char: "l", description: "Update installed plugins", default: false }),
		canary: Flags.boolean({ description: "Switch to the canary channel and update", default: false }),
		stable: Flags.boolean({ description: "Switch back to the stable channel", default: false }),
	};

	static examples = ["trailcam update", "trailcam update --plugins --check"];

	async run(): Promise<void> {
		const { flags } = await this.parse(Update);
		if (flags.canary && flags.stable) throw new CliUsageError("--canary and --stable are mutually exclusive");
		if (!flags.plugins) {
			process.stdout.write(`${UPDATE_MESSAGE}\n`);
			return;
		}

		const { installSqliteLockShim }: typeof SqliteLocks = require("@oh-my-pi/pi-natives/sqlite-locks");
		installSqliteLockShim();
		const { installGlobalProxyFetch }: typeof Proxy = require("@oh-my-pi/pi-ai/utils/proxy");
		installGlobalProxyFetch();
		const { initTheme }: typeof ThemeService = require("../ui/theme/service");
		initTheme();
		const { runPluginCommand }: typeof PluginCli = require("../cli/plugin-cli");
		await runPluginCommand({ action: "upgrade", args: [], flags: flags.check ? { dryRun: true } : {} });
	}
}
