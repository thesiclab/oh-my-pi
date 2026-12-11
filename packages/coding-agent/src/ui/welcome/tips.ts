/**
 * Welcome tips: one line of `tips.txt` per tip, picked once per session.
 *
 * A tip may carry markers and placeholders:
 * - ` [NEW]` (trailing): a fresh affordance, picked 4× as often and tagged.
 * - `{key:ctrl+r}`, `{keys:up,down}`, `{tap:left}`, `{action:<keybinding>}`:
 *   keys, formatted through the symbol preset.
 * - `[label](url)`: a link.
 */
import { formatKey, formatKeys, formatKeyTwice, type KeyStyle } from "@oh-my-pi/pi-tui/theme/keys";
import type { TspSpan, TspText } from "@oh-my-pi/pi-wire";
import tipsText from "./tips.txt" with { type: "text" };

const NEW = /\s*\[NEW\]\s*$/;
/** Pick weight of a `[NEW]` tip; others weigh 1. */
const NEW_WEIGHT = 4;

const LINES: readonly string[] = tipsText
	.split("\n")
	.map(line => line.trim())
	.filter(line => line.length > 0);

const TOTAL_WEIGHT = LINES.reduce((sum, tip) => sum + (NEW.test(tip) ? NEW_WEIGHT : 1), 0);

/** Pick a session tip by its weighted roll, independent of the renderer and glyph preset. */
export function welcomeTip(roll: number): string | undefined {
	let left = roll * TOTAL_WEIGHT;
	for (const tip of LINES) {
		left -= NEW.test(tip) ? NEW_WEIGHT : 1;
		if (left < 0) return tip;
	}
	return LINES.at(-1);
}

/** Whether `tip` ends in the `[NEW]` marker. */
export function isNewTip(tip: string): boolean {
	return NEW.test(tip);
}

/** How tip keys read: the key style, and how `{action:…}` placeholders resolve. */
export interface TipKeyStyle extends KeyStyle {
	/** The key a keybinding action is bound to, already formatted; undefined keeps the placeholder. */
	readonly action?: (action: string) => string | undefined;
}

const MODIFIERS: readonly string[] = ["ctrl", "alt", "shift", "super"];

const PLACEHOLDER = /\{(key|keys|tap|action):([^}]+)\}/g;

function isKeyName(key: string): boolean {
	const parts = key.split("+");
	return parts.every((part, i) => part.length > 0 && (i === parts.length - 1 || MODIFIERS.includes(part)));
}

/** `tip` with its key placeholders formatted; malformed ones stay as written. */
function expandTipKeys(tip: string, style: TipKeyStyle): string {
	return tip.replace(PLACEHOLDER, (placeholder, kind: string, value: string) => {
		if (kind === "action") return style.action?.(value) ?? placeholder;
		const keys = value.split(",");
		if (!keys.every(isKeyName)) return placeholder;
		if (kind === "keys") return formatKeys(keys, style);
		return kind === "key" ? formatKey(keys[0]!, style) : formatKeyTwice(keys[0]!, style);
	});
}

const LINK = /\[([^\]]+)\]\(([^\s)]+)\)/g;

/**
 * The tip body (markers dropped, keys formatted) as text: plain when it has
 * no links, else spans with `link` spans carrying their `href`.
 */
export function tipText(tip: string, style: TipKeyStyle): TspText {
	const body = expandTipKeys(tip.replace(NEW, ""), style);
	const spans: TspSpan[] = [];
	let cursor = 0;
	for (const match of body.matchAll(LINK)) {
		if (match.index > cursor) spans.push({ t: body.slice(cursor, match.index) });
		spans.push({ t: match[1]!, s: "link", href: match[2]! });
		cursor = match.index + match[0].length;
	}
	if (spans.length === 0) return body;
	if (cursor < body.length) spans.push({ t: body.slice(cursor) });
	return spans;
}
