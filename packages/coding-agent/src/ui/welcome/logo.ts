import type { TspSpan } from "@oh-my-pi/pi-wire";

export const TRAILCAM_MARK = "[Si][C]";
export const TRAILCAM_WORDMARK = "Trailcam";
export const TRAILCAM_BYLINE = "The SiC Lab · Dan & Mabus";
export const START_HINT = "Describe a task, or type / for commands.";

/** A brief accent reveal for the terminal lockup. */
export const INTRO_MS = 200;

export function launchTitle(mark = TRAILCAM_MARK, showAccent = true): readonly TspSpan[] {
	const wordmark: TspSpan = { t: TRAILCAM_WORDMARK, s: "text strong" };
	return mark ? [{ t: mark, s: showAccent ? "accent strong" : "text strong" }, { t: "  " }, wordmark] : [wordmark];
}
