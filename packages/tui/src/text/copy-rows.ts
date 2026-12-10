/** Copyable text behind a painted row. Columns use terminal cells, not string offsets. */
export interface CopyRow {
	readonly col: number;
	readonly text: string;
	/** Text between this and the preceding row: normally a newline, empty at an in-word wrap. */
	readonly join?: string;
}

/** Row-indexed and possibly sparse: unmapped rows keep the painter's ordinary selection behavior. */
export type CopyRows = readonly (CopyRow | undefined)[];

/** Place a child's copy map alongside its painted rows. */
export function placeCopyRows(out: (CopyRow | undefined)[], rows: CopyRows, top: number, left = 0): void {
	rows.forEach((row, index) => {
		if (row) out[top + index] = left ? { ...row, col: row.col + left } : row;
	});
}

/** Map offsets of expanded display text back to the input. Allocate only for lines containing tabs. */
export function tabOffsets(text: string, width: number): ((expanded: number) => number) | undefined {
	let at = text.indexOf("\t");
	if (at < 0) return undefined;
	const tabs: number[] = [];
	while (at >= 0) {
		tabs.push(at + tabs.length * (width - 1));
		at = text.indexOf("\t", at + 1);
	}
	return expanded => {
		let lo = 0;
		let hi = tabs.length;
		while (lo < hi) {
			const mid = (lo + hi) >>> 1;
			if (tabs[mid]! + width <= expanded) lo = mid + 1;
			else hi = mid;
		}
		return Math.min(expanded, tabs[lo] ?? expanded) - lo * (width - 1);
	};
}

/** Consume unpadded fragments of one logical line in order. Native word wrap can discard
 * spaces between fragments. Hard breaks, ANSI, display insets and fill do not enter this map.
 */
export class WrappedCopyLine {
	readonly #original: ((at: number) => number) | undefined;
	readonly #expanded: string;
	#offset = 0;
	#first = true;

	constructor(
		readonly source: string,
		readonly indent: number,
		tabWidth: number,
	) {
		this.#original = tabOffsets(source, tabWidth);
		this.#expanded = this.#original ? source.replaceAll("\t", " ".repeat(tabWidth)) : source;
	}

	take(fragment: string, last: boolean): CopyRow {
		const previous = this.#offset;
		let start = previous;
		if (fragment && fragment[0] !== " ") while (this.#expanded[start] === " ") start++;
		this.#offset = start + fragment.length;
		const skip = Math.min(fragment.length, Math.max(0, this.indent - start));
		const from = Math.max(previous, this.indent);
		const join = this.#first
			? undefined
			: this.source.slice(this.#original?.(from) ?? from, this.#original?.(start) ?? start);
		this.#first = false;
		return {
			col: skip,
			text: this.source.slice(
				this.#original?.(start + skip) ?? start + skip,
				last ? undefined : (this.#original?.(this.#offset) ?? this.#offset),
			),
			join,
		};
	}
}
