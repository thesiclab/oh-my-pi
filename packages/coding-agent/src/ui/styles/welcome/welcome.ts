/** Terminal look of the Trailcam welcome card (`omp.welcome`). */
import type { UiNode } from "@oh-my-pi/pi-tui";
import { type Block, defineRolePainter, EMPTY_BLOCK, type PaintContext } from "@oh-my-pi/pi-tui/term/paint";
import { styledText } from "@oh-my-pi/pi-tui/term/painters/layout";
import { replaceTabs, spaces, truncate, visibleWidth, wrap } from "@oh-my-pi/pi-tui/text/width";
import type { ColorDepth } from "@oh-my-pi/pi-tui/theme/color";
import type { Theme } from "@oh-my-pi/pi-tui/theme/contract";
import type { TspText } from "@oh-my-pi/pi-wire";
import { INTRO_MS, launchTitle, TRAILCAM_BYLINE } from "../../welcome/logo";
import { updatePercent, updateTone, type VersionUpdate, type WelcomeLook } from "../../welcome/welcome";

/** Cells of the download bar. */
const UPDATE_BAR = 10;
/** Widest a tip wraps. */
const TIP_MEASURE = 72;
/** Narrowest terminal that shows the tip. */
const TIP_MIN_COLUMNS = 50;
const TIP_LABEL = "Tip: ";
/** Text of the `[NEW]` tag and one hue turn of its rainbow. */
const NEW_TAG = "NEW!";
const NEW_GLOW_MS = 1500;

/** `lines` indented as one block whose widest line centers in `width`. */
function centered(lines: readonly string[], width: number): string[] {
	const widest = lines.reduce((max, line) => Math.max(max, visibleWidth(line)), 0);
	const indent = spaces(Math.floor((width - widest) / 2));
	return lines.map(line => indent + line);
}

/** Update indicator forms, widest first. */
function updateForms(theme: Theme, update: VersionUpdate): string[] {
	const head = theme.style(updateTone(update), `→ v${update.version}`);
	if (update.phase === "ready")
		return [`${head} ${theme.style("success", `${theme.symbols.symbol("status.success")} next launch`)}`, head];
	if (update.phase === "failed") {
		return [`${head} ${theme.style("warning", `${theme.symbols.symbol("status.warning")} update failed`)}`, head];
	}
	if (update.fraction === undefined) return [`${head} ${theme.style("muted", "updating…")}`, head];
	const fraction = Math.min(1, Math.max(0, update.fraction));
	const filled = Math.round(fraction * UPDATE_BAR);
	const bar =
		theme.style("accent", theme.symbols.symbol("progress.filled").repeat(filled)) +
		theme.style("dim", theme.symbols.symbol("progress.empty").repeat(UPDATE_BAR - filled));
	const percent = theme.style("accent", updatePercent(fraction));
	return [`${head} ${bar} ${percent}`, `${head} ${percent}`];
}

/** The rainbow `NEW!` tag at hue offset `phase`. */
function newTag(phase: number, depth: ColorDepth): string {
	const chars = [...NEW_TAG];
	let out = "\x1b[1m";
	chars.forEach((ch, i) => {
		const hue = Math.round(((i / chars.length + (((phase % 1) + 1) % 1)) % 1) * 360);
		out += `${Bun.color(`hsl(${hue}, 95%, 60%)`, depth === "truecolor" ? "ansi-16m" : "ansi-256") ?? ""}${ch}`;
	});
	return `${out}\x1b[0m`;
}

/** The tip body as terminal text: links underlined and linked, or `label (url)` where the terminal cannot link. */
function tipBody(tip: TspText, cx: PaintContext): string {
	if (typeof tip === "string") return tip;
	let out = "";
	for (const span of tip) {
		if (!span.href) out += span.t;
		else if (cx.hyperlinks) out += `\x1b]8;;${span.href}\x07${cx.theme.style("underline", span.t)}\x1b]8;;\x07`;
		else out += `${span.t} (${span.href})`;
	}
	return out;
}

/** The tip rows at `width` (at most), before centering; none when the width leaves no useful line. */
function tipRows(look: WelcomeLook, width: number, cx: PaintContext, phase: number): string[] {
	if (look.tip === undefined || width - TIP_LABEL.length < 8) return [];
	const { theme } = cx;
	const lines = wrap(replaceTabs(`${TIP_LABEL}${tipBody(look.tip, cx)}`), width).map(line => line.trimEnd());
	const rows = lines.map((line, index) =>
		theme.style(
			"em",
			index === 0 && line.startsWith(TIP_LABEL)
				? `${theme.style("customMessageLabel", TIP_LABEL)}${theme.style("muted", line.slice(TIP_LABEL.length))}`
				: theme.style("muted", line),
		),
	);
	if (look.isNew && rows.length > 0) {
		const tag = newTag(phase, theme.depth);
		const last = rows[rows.length - 1]!;
		if (visibleWidth(last) + 1 + NEW_TAG.length <= width) rows[rows.length - 1] = `${last} ${tag}`;
		else rows.push(tag);
	}
	return rows;
}

function paintWelcome(node: UiNode, cx: PaintContext): Block {
	const props = node.props() as { term?: WelcomeLook };
	const look = props.term;
	const { theme, width } = cx;
	const room = width - 2;
	if (!look || room < 4) return EMPTY_BLOCK;
	const elapsed = look.introStart === null || cx.reduceMotion ? INTRO_MS : cx.now(true) - look.introStart;
	const title = styledText(theme, launchTitle(undefined, elapsed >= INTRO_MS));
	let version = theme.style("dim", `v${look.version}`);
	if (look.update) {
		const free = room - visibleWidth(version) - 1;
		const form = updateForms(theme, look.update).find(candidate => visibleWidth(candidate) <= free);
		if (form) version += ` ${form}`;
	}
	const rows = centered(
		[title, theme.style("muted", TRAILCAM_BYLINE), version].map(line => truncate(line, room)),
		width,
	);
	if (width >= TIP_MIN_COLUMNS) {
		const phase = look.isNew && look.introStart !== null ? cx.now() / NEW_GLOW_MS : 0;
		const tip = tipRows(look, Math.min(room, TIP_MEASURE), cx, phase);
		if (tip.length > 0) rows.push("", ...tip.flatMap(line => centered([line], width)));
	}
	return rows.length > 0 ? { rows } : EMPTY_BLOCK;
}

defineRolePainter("card", "omp.welcome", paintWelcome);
