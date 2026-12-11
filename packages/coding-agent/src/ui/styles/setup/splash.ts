/** Terminal look of the startup splash (`omp.setup.splash`). */
import type { UiNode } from "@oh-my-pi/pi-tui";
import { type Block, defineRolePainter, type PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { styledText } from "@oh-my-pi/pi-tui/term/painters/layout";
import { truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { formatKey, keyStyleOf } from "@oh-my-pi/pi-tui/theme/keys";
import { INTRO_MS, launchTitle, TRAILCAM_BYLINE } from "../../welcome/logo";

/** Terminal facts of the splash: version and the clock time the intro counts from. */
export type SplashTerm = { readonly start: number; readonly version: string };

/** `text` centered in `width` cells (cut to fit). */
export function centered(text: string, width: number): string {
	const shown = truncate(text, width);
	return `${" ".repeat(Math.max(0, Math.floor((width - visibleWidth(shown)) / 2)))}${shown}`;
}

/** The splash frame, also painted under the wizard during its dissolve. */
export function splashRows(theme: Theme, width: number, height: number, elapsed: number, version?: string): string[] {
	const rows = Array<string>(height).fill("");
	if (height === 0) return rows;
	const content = [
		styledText(theme, launchTitle(undefined, elapsed >= INTRO_MS)),
		theme.style("muted", TRAILCAM_BYLINE),
	];
	if (version !== undefined) content.push(theme.style("dim mono", `v${version}`));
	const top = Math.max(0, Math.floor((height - content.length - 1) / 2));
	for (let i = 0; i < content.length && top + i < height - 1; i++) {
		rows[top + i] = centered(content[i]!, width);
	}
	const enter = formatKey("enter", keyStyleOf(theme.symbols, process.platform));
	rows[height - 1] = centered(theme.style("muted", enter ? `Press ${enter} to begin` : "Continue"), width);
	return rows;
}

function paintSplash(node: UiNode, cx: PaintContext): Block {
	const term = (node.props() as { term?: SplashTerm }).term;
	const height = cx.height ?? 24;
	const t = cx.reduceMotion ? INTRO_MS : cx.now() - (term?.start ?? 0);
	return {
		rows: splashRows(cx.theme, cx.width, height, t, term?.version),
		hits: [{ row: 0, col: 0, width: cx.width, height, node, act: "skip" }],
	};
}

defineRolePainter("col", "omp.setup.splash", paintSplash);
