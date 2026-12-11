/**
 * The Trailcam brand mark for terminals (the setup screens): the TRAILCAM
 * half-block lettering of the start screen, and the wordmark.
 */
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import { APP_NAME } from "@oh-my-pi/pi-utils/dirs";
import { LETTERING, LETTERING_WIDTH } from "./evidence";

/** The block-grid logo: the start screen's TRAILCAM lettering. */
export const LOGO: readonly string[] = LETTERING;

/** Columns of {@link LOGO}. */
export const LOGO_WIDTH = LETTERING_WIDTH;

/** The wordmark: the CLI name, as the native lockups label the logo. */
export const WORDMARK: readonly string[] = [APP_NAME];

/** `art` painted in the theme's strong accent. */
export function paintArt(art: readonly string[], theme: Theme): string[] {
	return art.map(row => theme.style("strong", theme.fg("accent", row)));
}
