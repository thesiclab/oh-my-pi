import * as fs from "node:fs/promises";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { lookup } from "@oh-my-pi/pi-coding-agent/config/registry";
import { getCustomThemesDir } from "@oh-my-pi/pi-utils/dirs";
import { isEexist } from "@oh-my-pi/pi-utils/fs-error";
import { trailcamThemes } from "./themes";

export default async function trailcam(pi: ExtensionAPI): Promise<void> {
	const directory = getCustomThemesDir();
	await fs.mkdir(directory, { recursive: true });
	await Promise.all(
		Object.values(trailcamThemes).map(async theme => {
			try {
				await fs.writeFile(path.join(directory, `${theme.name}.json`), JSON.stringify(theme, null, "\t") + "\n", {
					flag: "wx",
				});
			} catch (error) {
				if (!isEexist(error)) throw error;
			}
		}),
	);

	const settings = pi.pi.settings;
	for (const [id, value] of [
		["theme.dark", trailcamThemes.dark.name],
		["theme.light", trailcamThemes.light.name],
		["tui.colorfulMarkdown", false],
	] as const) {
		const setting = lookup(id);
		if (setting && !setting.isConfigured(settings)) setting.override(settings, value);
	}

	if (settings.workshopProfile) return; // The workshop frame draws its own masthead.
	const showBanner = (_event: unknown, ctx: ExtensionContext) => {
		if (!ctx.hasUI || ctx.mode !== "tui" || lookup("startup.quiet")?.get(settings)) return;
		ctx.ui.setWidget("trailcam-banner", (_ui, theme) => ({
			render: () => [
				theme.bold(theme.fg("accent", "Trailcam CLI")) + theme.fg("text", " · built on Oh My Pi (MIT)"),
			],
		}));
	};
	pi.on("session_start", showBanner);
	pi.on("session_switch", showBanner);
}
