/** @jsxImportSource @oh-my-pi/pi-tui */
import type { JSXNode } from "@oh-my-pi/pi-tui";
import { defineRolePainter, EMPTY_BLOCK } from "@oh-my-pi/pi-tui/term/paint";
import { offsetBlock } from "@oh-my-pi/pi-tui/term/painters/layout";
import { type CopyRow, placeCopyRows } from "@oh-my-pi/pi-tui/text/copy-rows";
import { padTo, truncate, visibleWidth } from "@oh-my-pi/pi-tui/text/width";

/** A decoration around the existing rendered message, never around its source or clipboard text. */
export function SpeakerFrame(props: { speaker: "user" | "assistant"; children: JSXNode }): JSXNode {
	return (
		<card role={`trailcam.speaker.${props.speaker}`} head={props.speaker === "user" ? "→ User" : "← Assistant"}>
			{props.children}
		</card>
	);
}

for (const [speaker, label] of [
	["user", "→ User"],
	["assistant", "← Assistant"],
] as const) {
	defineRolePainter("card", `trailcam.speaker.${speaker}`, (node, cx) => {
		const child = node.children()[0];
		if (!child) return EMPTY_BLOCK;
		if (cx.width < 4) return cx.paint(child, cx.width);
		const inner = cx.width - 2;
		const block = cx.paint(child, inner);
		if (!block.rows.length) return block; // A tool-only or hidden reply leaves no empty frame.
		const title = truncate(` ${label} `, inner, "");
		const rows = [
			`╭${title}${"─".repeat(inner - visibleWidth(title))}╮`,
			...block.rows.map(row => `│${padTo(row, inner)}│`),
			`╰${"─".repeat(inner)}╯`,
		];
		const copyRows: (CopyRow | undefined)[] | undefined = block.copyRows && [];
		if (block.copyRows && copyRows) placeCopyRows(copyRows, block.copyRows, 1, 1);
		return {
			...block,
			rows,
			copyRows,
			copyFrames: [{ top: 0, height: rows.length, inset: 1 }],
			...offsetBlock(block, 1, 1),
			...(block.historyMark ? { historyMark: { ...block.historyMark, row: block.historyMark.row + 1 } } : {}),
			...(block.stable ? { stable: block.stable + 1 } : {}),
		};
	});
}
