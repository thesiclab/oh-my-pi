import { withFileLock } from "@oh-my-pi/pi-utils/file-lock";
import { EssenceClient, EssenceError, type Operation } from "./client";

export const kinds = {
	portrait: "Portrait",
	landscape: "Landscapes",
	stroke: "Strokes",
	brush: "Brushes",
	month: "Monthly sketches",
} as const;
export type Kind = keyof typeof kinds;
export type ContentOperation =
	| "browse.list"
	| "browse.read"
	| "browse.edit"
	| "browse.triggers"
	| "sketch.append"
	| "context.select";
export type LoadEvent = "start" | "resume" | "switch" | "compact" | "input";
export type Item = { id: string; title: string; triggers?: string[] };
export const budget = 16_384;
export function invalid(): never {
	throw new EssenceError("transport");
}
function obj(v: unknown): Record<string, unknown> {
	if (!v || typeof v !== "object" || Array.isArray(v)) invalid();
	return v as Record<string, unknown>;
}
export function kindOf(id: string): Kind | undefined {
	if (id === "portrait") return "portrait";
	return /^(landscape|stroke|brush|month):[\w.-]{1,160}$/u.exec(id)?.[1] as Kind | undefined;
}
function identifier(v: unknown): string {
	return typeof v === "string" && kindOf(v) ? v : invalid();
}
function next(v: unknown, at: number) {
	return v === null || (typeof v === "number" && Number.isSafeInteger(v) && v > at) ? v : invalid();
}
function digest(v: unknown) {
	return typeof v === "string" && /^[a-f0-9]{64}$/.test(v) ? v : invalid();
}
export function display(s: string) {
	return s.replace(/\r\n/g, "\n").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, c => (c === "\n" || c === "\t" ? c : "�"));
}
export class Content {
	constructor(
		private client: EssenceClient,
		private path: string,
		private lockFile: string,
		private check: (write: boolean) => void,
	) {}
	private async call(op: Operation, args: Record<string, unknown>, write = false) {
		const invoke = async () => {
			this.check(write);
			const value = await this.client.request(op, { ...args, path: this.path });
			this.check(false);
			return obj(value);
		};
		return write ? withFileLock(this.lockFile, invoke) : invoke();
	}
	async list(kind: Kind, cursor: number) {
		const res = await this.call("browse.list", { kind, cursor });
		if (!Array.isArray(res.items)) invalid();
		const items: Item[] = res.items.map(v => {
			const { id, title, triggers } = obj(v);
			if (
				kindOf(identifier(id)) !== kind ||
				typeof title !== "string" ||
				(triggers !== undefined && !(Array.isArray(triggers) && triggers.every(t => typeof t === "string")))
			)
				invalid();
			return {
				id: identifier(id),
				title,
				triggers: triggers as string[] | undefined,
			};
		});
		return { items, next: next(res.nextCursor, cursor) };
	}
	async read(id: string, cursor: number, query?: string) {
		const res = await this.call("browse.read", {
			id,
			cursor,
			...(query && { query }),
		});
		if (res.id !== id || typeof res.text !== "string") invalid();
		const links = res.links ?? [];
		if (!Array.isArray(links)) invalid();
		const triggers = res.triggers;
		if (triggers !== undefined && !(Array.isArray(triggers) && triggers.every(t => typeof t === "string"))) invalid();
		return {
			text: display(res.text),
			hash: digest(res.baseHash),
			next: next(res.nextCursor, cursor),
			links: links.map(identifier),
			triggers: triggers as string[] | undefined,
		};
	}
	async triggers(id: string, baseHash: string, triggers: string[]) {
		const res = await this.call("browse.triggers", { id, baseHash, triggers }, true);
		if (res.id !== id) invalid();
		digest(res.baseHash);
	}
	async append(text: string) {
		const res = await this.call("sketch.append", { text }, true);
		const id = identifier(res.id);
		return kindOf(id) === "month" ? id : invalid();
	}
	/** `sketchBytes` reserves part of `bytes` for the newest sketchbook lines (companion `recentSketches` v1). */
	async select(event: LoadEvent, bytes: number, actionLandscape?: string, query?: string, sketchBytes = 0) {
		const res = await this.call("context.select", {
			event,
			budgetBytes: bytes,
			...(actionLandscape && { actionLandscape }),
			...(query && { query }),
			...(sketchBytes && { sketchBytes }),
		});
		if (!Array.isArray(res.items) || !Array.isArray(res.omittedIds)) invalid();
		const omitted = new Set(res.omittedIds.map(identifier));
		const documents = new Map<string, string>();
		let sketch = false;
		for (const v of res.items) {
			const { id: key, text, omitted: partial } = obj(v);
			const id = identifier(key);
			const month = event !== "input" && kindOf(id) === "month";
			if (
				typeof text !== "string" ||
				typeof partial !== "boolean" ||
				documents.has(id) ||
				(month
					? sketch || Buffer.byteLength(text) > sketchBytes
					: event === "input"
						? kindOf(id) !== "landscape"
						: id !== "portrait" && id !== actionLandscape)
			)
				invalid();
			sketch ||= month;
			bytes -= Buffer.byteLength(text);
			if (bytes < 0) invalid();
			documents.set(id, text);
			// Older sketch lines are left out by design, not a truncation to report.
			if (partial && !month) omitted.add(id);
		}
		return { documents, omitted };
	}
	/**
	 * Record one portrait append through the learned-changes journal, so review and undo cover it.
	 * `approve` applies it at once, like automatic synthesis; otherwise it waits in Changes.
	 */
	async propose(
		source: Record<string, string | number>,
		model: { provider: string; id: string },
		section: string,
		append: string,
		reason: string,
		approve: boolean,
	) {
		const targets = [{ documentId: "portrait", sectionId: section }];
		const prepared = await this.call("proposal.prepare", {
			source,
			model,
			targets,
			messages: [{ role: "assistant", text: `${append}\n\nReason: ${reason}` }],
		});
		if (typeof prepared.snapshotId !== "string" || typeof prepared.prompt !== "string") invalid();
		let prompt: Record<string, unknown>;
		try {
			prompt = obj(JSON.parse(prepared.prompt));
		} catch {
			invalid();
		}
		const target = Array.isArray(prompt.targets)
			? prompt.targets.map(obj).find(t => t.sectionId === section)
			: undefined;
		if (typeof prompt.requestHash !== "string" || typeof target?.baseHash !== "string") invalid();
		const output = JSON.stringify({
			schemaVersion: 1,
			requestHash: prompt.requestHash,
			edits: [{ documentId: "portrait", sectionId: section, baseHash: target.baseHash, append, reason }],
		});
		const recorded = await this.call(
			"proposal.record",
			{ source, model, targets, snapshotId: prepared.snapshotId, output },
			true,
		);
		if (typeof recorded.proposalId !== "string" || typeof recorded.status !== "string") invalid();
		if (!approve || recorded.status !== "pending") return recorded.status;
		const approved = await this.call("proposal.approve", { proposalId: recorded.proposalId }, true);
		return typeof approved.status === "string" ? approved.status : invalid();
	}
	/** True when the portrait's Identity section holds nothing but its heading and template comments. */
	async identityEmpty() {
		const { text } = await this.read("portrait", 0);
		const one = /^### 1\.[^\n]*\n/m.exec(text);
		const two = /^### 2\./m.exec(text);
		// An Identity longer than the first page is not empty.
		if (!one || !two || two.index < one.index) return false;
		return !text
			.slice(one.index + one[0].length, two.index)
			.replace(/<!--[\s\S]*?(?:-->|$)/g, "")
			.trim();
	}
	/** Replace the Identity section's body, against the exact portrait revision it was read from. */
	async writeIdentity(identity: string) {
		let raw = "",
			hash: string | undefined,
			cursor = 0;
		for (;;) {
			const page = await this.call("browse.read", { id: "portrait", cursor });
			if (page.id !== "portrait" || typeof page.text !== "string") invalid();
			const pageHash = digest(page.baseHash);
			if (hash !== undefined && pageHash !== hash) throw new EssenceError("conflict");
			hash = pageHash;
			raw += page.text;
			const following = next(page.nextCursor, cursor);
			if (following === null) break;
			cursor = following;
		}
		const heads = [...raw.matchAll(/^### (\d+)\. [^\r\n]*(\r?\n|$)/gm)];
		const one = heads.find(h => h[1] === "1");
		const two = heads.find(h => h[1] === "2");
		if (!one || !two || two.index < one.index) throw new Error("The portrait's section headings are out of order.");
		const nl = one[2] || "\n";
		const body = identity.trim().replace(/\r?\n/g, nl);
		const text = `${raw.slice(0, one.index + one[0].length)}${nl}${body}${nl}${nl}${raw.slice(two.index)}`;
		const res = await this.call("browse.edit", { id: "portrait", baseHash: hash, text }, true);
		if (res.id !== "portrait") invalid();
		digest(res.baseHash);
	}
}
