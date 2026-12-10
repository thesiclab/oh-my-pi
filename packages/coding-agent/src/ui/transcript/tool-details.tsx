/** @jsxImportSource @oh-my-pi/pi-tui */
import { type Accessor, computed, type JSXNode, type KeyEvent, signal, type UiNode } from "@oh-my-pi/pi-tui";
import { dropCutImages } from "@oh-my-pi/pi-tui/driver/images/anchor";
import type { FullscreenSidePane } from "@oh-my-pi/pi-tui/term/backend";
import { defineRolePainter, EMPTY_BLOCK } from "@oh-my-pi/pi-tui/term/paint";
import { truncate } from "@oh-my-pi/pi-tui/text/width";
import { termOf } from "../styles/messages/fill";
import { conciseLine, type ToolCall } from "./tool-block";

interface Activity {
	readonly id: Accessor<string>;
	readonly detail: UiNode;
	readonly name: string;
	readonly visible: Accessor<boolean>;
}

// Only this row is a pointer target. A click pins it without focusing a widget or expanding chat.
defineRolePainter("col", "trailcam.activity", (node, cx) => {
	const child = node.children()[0];
	if (!child) return EMPTY_BLOCK;
	const selected = termOf<{ pinned: boolean }>(node).pinned;
	const room = Math.max(1, cx.width - 2);
	const row = cx.paint(child, room).rows.find(line => Bun.stripANSI(line).trim());
	return row === undefined
		? EMPTY_BLOCK
		: {
				rows: [truncate(`${selected ? "▸ " : "  "}${row}`, cx.width)],
				hits: [{ node, act: "pin", row: 0, col: 0, width: cx.width, height: 1 }],
			};
});

/** One view of the mounted calls, not a second event log. Rebuilds, removals and session switches
 * automatically replace its source; detail renderers share the chat row's call and lifetime. */
export class ToolDetails {
	readonly #activity = new WeakMap<UiNode, Activity>();
	readonly #entries: Accessor<Activity[]>;
	readonly #pin = signal<Accessor<string> | undefined>(undefined);
	readonly latest = signal<Accessor<string> | undefined>(undefined);
	readonly #openNarrow = signal(false);
	readonly #hideWide = signal(false);
	readonly #offset = signal(0);
	#maxOffset = 0;

	constructor(main: Accessor<readonly UiNode[]>) {
		this.#entries = computed(() => {
			const out: Activity[] = [];
			for (const block of main())
				for (const row of block.children()) {
					const entry = this.#activity.get(row);
					if (entry?.visible()) out.push(entry);
				}
			return out;
		});
	}

	row(call: ToolCall, id: Accessor<string>, detail: UiNode, full: Accessor<boolean>, reply?: JSXNode): JSXNode {
		const facts = call.facts;
		const visible = computed(() => !detail.props().hidden);
		const entry: Activity = { id, detail, name: call.name, visible };
		// Extension-shaped compact output supplies its own summary. Do not recover an intent or
		// arguments that the presenter chose not to display.
		const concise = (
			<tool
				name={call.name}
				title={call.label}
				role={`omp.tool.${call.name}`}
				status={call.status}
				took={() => call.state().elapsedMs}
				term={() => ({
					compact: "concise",
					alwaysDuration: true,
					activityLine: conciseLine(call),
					startedAt: facts.startedAt(),
					running: facts.running(),
				})}
			/>
		);
		const row = (
			<col
				role="trailcam.activity"
				term={() => ({ pinned: this.#pin() === id })}
				hidden={() => !visible()}
				onAction={() => this.#select(entry)}
			>
				{() => (full() ? concise : detail)}
			</col>
		) as UiNode;
		const block = reply
			? ((
					<col>
						{() => (full() ? reply : undefined)}
						{row}
					</col>
				) as UiNode)
			: row;
		this.#activity.set(block, entry);
		return block;
	}

	#select(entry: Activity): void {
		this.#pin.set(entry.id);
		this.#offset.set(0);
		this.#openNarrow.set(true);
		this.#hideWide.set(false);
	}

	key(key: KeyEvent, columns: number): boolean {
		if (key.kind === "release") return false;
		switch (key.id) {
			case "f6": {
				const state = columns < 96 ? this.#openNarrow : this.#hideWide;
				state.set(!state.peek());
				return true;
			}
			case "f7":
			case "f8": {
				const entries = this.#entries();
				const pin = this.#pin.peek();
				const index = pin ? entries.findIndex(entry => entry.id === pin) : -1;
				const at =
					index < 0
						? key.id === "f7"
							? entries.length - 1
							: 0
						: Math.min(entries.length - 1, Math.max(0, index + (key.id === "f7" ? -1 : 1)));
				if (entries[at]) this.#select(entries[at]);
				return true;
			}
			case "f9":
				this.#pin.set(undefined);
				this.#openNarrow.set(true);
				this.#hideWide.set(false);
				return true;
			case "shift+pageUp":
			case "shift+pageDown":
				if (!this.#pin.peek() || (columns < 96 ? !this.#openNarrow.peek() : this.#hideWide.peek())) return false;
				this.#scroll(key.id === "shift+pageUp" ? -8 : 8);
				return true;
			default:
				return false;
		}
	}

	readonly #scroll = (by: number): void => {
		if (!this.#pin.peek()) {
			const entries = this.#entries();
			const last = entries.find(entry => entry.id === this.latest.peek()) ?? entries.at(-1);
			if (!last || by >= 0) return;
			this.#select(last);
			this.#offset.set(this.#maxOffset);
		}
		this.#offset.update(row => Math.min(this.#maxOffset, Math.max(0, row + by)));
	};

	pane(columns: number): FullscreenSidePane | undefined {
		const narrow = columns < 96;
		if (narrow ? !this.#openNarrow() : this.#hideWide()) return undefined;
		return { width: narrow ? columns : Math.floor(columns / 2), scroll: this.#scroll, rows: this.#rows };
	}

	readonly #rows: FullscreenSidePane["rows"] = (columns, height, paint) => {
		if (!height) return [];
		const width = Math.max(1, columns - 1);
		const entries = this.#entries();
		const selected = this.#pin();
		const pin = selected && entries.find(entry => entry.id === selected);
		const rows = [truncate(pin ? `Pinned: ${pin.name} · F9 Follow live` : "Tool details · Following live", width)];
		const room = Math.max(0, height - 2);
		if (pin) {
			const body = paint(pin.detail, width).rows;
			this.#maxOffset = Math.max(0, body.length - room);
			const start = Math.min(this.#maxOffset, this.#offset());
			rows.push(...body.slice(start, start + room));
		} else {
			// A parallel call can stream again after a newer call finished. Its newest output belongs
			// at the tail of the live pane, without moving either call's row in chat.
			const latest = this.latest();
			const active = latest && entries.find(entry => entry.id === latest);
			let remaining = room;
			const chunks: string[][] = [];
			const append = (entry: Activity) => {
				const body = paint(entry.detail, width).rows;
				if (remaining === room) this.#maxOffset = Math.max(0, body.length - room);
				chunks.push(body.slice(-remaining));
				remaining -= body.length;
			};
			if (active && remaining) append(active);
			for (let i = entries.length - 1; i >= 0 && remaining > 0; i--) {
				if (entries[i] !== active) append(entries[i]!);
			}
			for (let i = chunks.length - 1; i >= 0; i--) rows.push(...chunks[i]!);
			if (!entries.length && room) rows.push("No visible tool calls");
		}
		dropCutImages(rows, 1);
		while (rows.length < height - 1) rows.push("");
		if (height > 1) rows.push(truncate("F6 view · F7/F8 call · F9 live · Shift+Pg scroll", width));
		return rows.map(row => (columns > 1 ? `│${truncate(row, width, "")}` : "│"));
	};
}
