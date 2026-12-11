/**
 * The omp brand mark for terminals (the setup screens): a block-grid logo
 * painted with a diagonal pink → violet → cyan gradient, and the wordmark.
 */
import type { ColorDepth } from "@oh-my-pi/pi-tui/theme/color";
import { APP_NAME } from "@oh-my-pi/pi-utils/dirs";

/** The block-grid logo. */
export const LOGO: readonly string[] = ["████████████", "   ██  ██   ", "   ██  ██   ", "   ▒▒  ██   ", "       ██   "];

/** Columns of {@link LOGO}. */
export const LOGO_WIDTH = 12;

/** The wordmark set beside the logo, above the version. */
export const WORDMARK: readonly string[] = [APP_NAME];

/** Gradient stops along the diagonal (truecolor). */
const STOPS: readonly (readonly [number, number, number])[] = [
	[248, 79, 204],
	[147, 98, 244],
	[0, 219, 228],
];

/** The gradient on the 256-color palette. */
const RAMP_256 = [206, 170, 134, 99, 69, 74, 44];

/** Foreground SGR of the gradient at diagonal position `t` in [0, 1]. */
function gradientSgr(t: number, depth: ColorDepth): string {
	if (depth === "truecolor") {
		const at = t * (STOPS.length - 1);
		const i = Math.min(STOPS.length - 2, Math.floor(at));
		const f = at - i;
		const from = STOPS[i]!;
		const to = STOPS[i + 1]!;
		const channel = (c: number) => Math.round(from[c]! + (to[c]! - from[c]!) * f);
		return `\x1b[38;2;${channel(0)};${channel(1)};${channel(2)}m`;
	}
	const index = Math.min(RAMP_256.length - 1, Math.max(0, Math.floor(t * (RAMP_256.length - 1) + 0.5)));
	return `\x1b[38;5;${RAMP_256[index]}m`;
}

/** `art` painted with the gradient running top-left to bottom-right. */
export function gradientArt(art: readonly string[], depth: ColorDepth): string[] {
	const width = Math.max(...art.map(row => row.length));
	const xSpan = Math.max(1, width - 1);
	const ySpan = Math.max(1, art.length - 1);
	return art.map((row, y) => {
		let out = "";
		for (let x = 0; x < row.length; x++) {
			const ch = row[x]!;
			if (ch === " ") {
				out += ch;
				continue;
			}
			out += `${gradientSgr((x / xSpan + y / ySpan) / 2, depth)}${ch}\x1b[0m`;
		}
		return out;
	});
}
