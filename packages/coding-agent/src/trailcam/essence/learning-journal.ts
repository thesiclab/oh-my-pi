import * as fs from "node:fs";
import * as path from "node:path";
import { isRecord, untilAborted } from "@oh-my-pi/pi-utils";
import {
	SESSION_TITLE_SLOT_ENTRY_TYPE,
	sessionEntryLeafId,
	type SessionEntry,
	type SessionHeader,
} from "../../session/session-entries";
import type { ReadonlySessionManager } from "../../session/session-manager";
import { parseTitleSlotLine } from "../../session/session-title-slot";
import {
	type LearningQueue,
	MAX_JOURNAL_ENTRIES,
	MAX_LEARNING_SPAN,
	validLearningId,
	type RangeRef,
	type Work,
} from "./learning-queue";
import { eligible, visibleMessage } from "./learning-slice";
import { trustedDirectory } from "./trusted-path";

const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const JOURNAL_MS = 1500;
const forkTriggers = ["fork", "rewind", "retry", "edit", "transfer"];
const entryTypes: Record<string, true> = {
	message: true,
	model_usage: true,
	thinking_level_change: true,
	model_change: true,
	service_tier_change: true,
	sampling_change: true,
	compaction: true,
	branch_summary: true,
	custom: true,
	custom_message: true,
	label: true,
	title_change: true,
	ttsr_injection: true,
	mode_change: true,
	credential_pin: true,
	reset_boundary: true,
};

export function learningSession(header: SessionHeader | null | undefined): boolean {
	return !!header && (!header.parentSession || forkTriggers.some(t => t === header.forkTrigger));
}
function checkSource(st: fs.BigIntStats): string {
	// The chat writer can create 0644 journals under the user's session directory.
	// Never accept writable-by-others files, aliases, devices or shared parents.
	if (
		!st.isFile() ||
		st.nlink !== 1n ||
		st.uid !== BigInt(process.getuid!()) ||
		(st.mode & 0o022n) !== 0n ||
		st.size > BigInt(MAX_JOURNAL_BYTES)
	)
		throw new Error("invalid_source");
	return `${st.dev}:${st.ino}`;
}
function tag(key: string, ref: RangeRef, ordinal: number, entry: SessionEntry): string {
	// Bind exactly the projection that could be sent, and its position. Never persist even oversized text.
	return new Bun.CryptoHasher("sha256", key)
		.update(
			JSON.stringify([
				ref.revision,
				ref.storeId,
				ref.profileId,
				ref.sessionId,
				ref.branchId,
				ref.locator,
				ref.sourceId,
				ordinal,
				entry.id,
				entry.parentId,
				visibleMessage(entry) ?? null,
			]),
		)
		.digest("hex");
}
export class SessionFloor {
	#count: number;
	#tail?: string;
	#generation?: number;
	constructor(manager: ReadonlySessionManager, generation?: number) {
		const entries = manager.getEntries();
		this.#count = entries.length;
		this.#tail = entries.at(-1)?.id;
		this.#generation = generation;
	}
	capture(
		manager: ReadonlySessionManager,
		queue: LearningQueue,
		storeId: string,
		profileId: string,
		revision: string,
		key: string,
	): void {
		const locator = manager.getSessionFile();
		if (!locator || !learningSession(manager.getHeader())) return;
		const entries = manager.getEntries();
		const from = this.#count;
		if (entries.length > MAX_JOURNAL_ENTRIES || entries.some(e => e.type === "session_init")) return;
		const generation = queue.captureGeneration(revision);
		if (
			generation !== undefined &&
			generation === this.#generation &&
			(!from || entries[from - 1]?.id === this.#tail) &&
			entries.length > from
		) {
			if (!trustedDirectory(path.dirname(locator))) throw new Error("invalid_source");
			const sourceId = checkSource(fs.lstatSync(locator, { bigint: true }));
			const branch = manager.getBranch();
			if (branch.length > MAX_JOURNAL_ENTRIES) throw new Error("invalid_source");
			const firstChild = new Map<string | null, string>();
			const fresh = new Set<string>();
			for (let i = 0; i < entries.length; i++) {
				const { id, parentId } = entries[i];
				if (!firstChild.has(parentId)) firstChild.set(parentId, id);
				if (i >= from) fresh.add(id);
			}
			const branchId = branch.findLast(e => firstChild.get(e.parentId) !== e.id)?.id ?? "main";
			const sessionId = manager.getSessionId();
			const deadline = performance.now() + JOURNAL_MS;
			for (let i = 0; i < branch.length;) {
				if (performance.now() >= deadline) throw new Error("invalid_source");
				if (!fresh.has(branch[i].id)) {
					i++;
					continue;
				}
				const through = i + MAX_LEARNING_SPAN;
				let start = i,
					end = -1;
				while (i < through && i < branch.length && fresh.has(branch[i].id)) {
					if (eligible(branch[i])) {
						if (end < 0) start = i;
						end = i;
					}
					i++;
				}
				if (end < 0) continue;
				const ref = {
					locator,
					sourceId,
					storeId,
					profileId,
					sessionId,
					branchId,
					revision,
					start,
					end,
					firstId: branch[start].id,
					lastId: branch[end].id,
					proof: "",
				};
				for (let n = start; n <= end; n++) {
					if (performance.now() >= deadline) throw new Error("invalid_source");
					ref.proof += tag(key, ref, n, branch[n]);
				}
				queue.enqueue(ref, n => branch[n].id, generation);
			}
		}
		this.#count = entries.length;
		this.#tail = entries.at(-1)?.id;
		this.#generation = generation;
	}
}

function validateMessage(value: unknown): void {
	if (!isRecord(value) || typeof value.role !== "string" || !validLearningId(value.role))
		throw new Error("invalid_source");
	if (value.role !== "user" && value.role !== "assistant") return;
	const { content, richText, attribution, synthetic, stopReason } = value;
	if (value.role === "assistant" && (!Array.isArray(content) || typeof stopReason !== "string"))
		throw new Error("invalid_source");
	if (
		value.role === "user" &&
		((attribution !== undefined && typeof attribution !== "string") ||
			(synthetic !== undefined && typeof synthetic !== "boolean"))
	)
		throw new Error("invalid_source");
	if (
		typeof content !== "string" &&
		(!Array.isArray(content) ||
			content.length > 1024 ||
			content.some(
				p =>
					!isRecord(p) ||
					!validLearningId(p.type) ||
					(p.type === "text" &&
						(typeof p.text !== "string" ||
							(p.textSignature !== undefined && typeof p.textSignature !== "string"))),
			))
	)
		throw new Error("invalid_source");
	if (
		richText !== undefined &&
		(!Array.isArray(richText) ||
			richText.length > 1024 ||
			richText.some(
				p =>
					typeof p !== "string" &&
					(!isRecord(p) || !validLearningId(p.type) || (p.type === "md" && typeof p.data !== "string")),
			))
	)
		throw new Error("invalid_source");
}

/** Prepare only from an identity-checked descriptor, never by reopening a checked path. No journal is modified. */
export async function readLearningRange(w: Work, key: string, signal: AbortSignal): Promise<SessionEntry[]> {
	const bounded = AbortSignal.any([signal, AbortSignal.timeout(JOURNAL_MS)]);
	return untilAborted(bounded, () => readRange(w, key, bounded));
}

async function readRange(w: Work, key: string, signal: AbortSignal): Promise<SessionEntry[]> {
	const deadline = performance.now() + JOURNAL_MS;
	const check = () => {
		signal.throwIfAborted();
		if (performance.now() >= deadline) throw new Error("invalid_source");
	};
	if (!trustedDirectory(path.dirname(w.locator))) throw new Error("invalid_source");
	const fd = await fs.promises.open(
		w.locator,
		fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
	);
	const parents = new Map<string, { parent: string | null; depth: number; branch: string }>();
	const firstChild = new Set<string | null>();
	const window = new Map<string, SessionEntry>();
	let header = false,
		leaf: string | null = null,
		lines = 0;
	try {
		const before = await fd.stat({ bigint: true });
		if (checkSource(before) !== w.sourceId) throw new Error("invalid_source");
		const size = Number(before.size);
		const buffer = Buffer.allocUnsafe(Math.min(size, MAX_RECORD_BYTES + 1));
		const decoder = new TextDecoder("utf-8", { fatal: true });
		let length = 0;
		let offset = 0;
		while (offset < size) {
			check();
			const { bytesRead } = await fd.read(
				buffer,
				length,
				Math.min(64 * 1024, buffer.length - length, size - offset),
				offset,
			);
			if (!bytesRead) throw new Error("invalid_source");
			length += bytesRead;
			offset += bytesRead;
			let start = 0;
			for (;;) {
				const end = buffer.subarray(0, length).indexOf(10, start);
				if (end < 0) break;
				check();
				if (++lines > MAX_JOURNAL_ENTRIES + 2 || end - start > MAX_RECORD_BYTES) throw new Error("invalid_source");
				const line = decoder.decode(buffer.subarray(start, end));
				start = end + 1;
				const e: unknown = JSON.parse(line);
				if (!isRecord(e)) throw new Error("invalid_source");
				if (lines === 1 && e.type === SESSION_TITLE_SLOT_ENTRY_TYPE && parseTitleSlotLine(line)) continue;
				if (!header) {
					if (
						e.type !== "session" ||
						e.id !== w.sessionId ||
						typeof e.cwd !== "string" ||
						!validLearningId(e.timestamp) ||
						(e.version !== undefined && ![1, 2, 3].includes(Number(e.version))) ||
						(e.version !== undefined && typeof e.version !== "number") ||
						(e.parentSession !== undefined &&
							(!validLearningId(e.parentSession) || !forkTriggers.some(t => t === e.forkTrigger)))
					)
						throw new Error("invalid_source");
					header = true;
					continue;
				}
				if (
					typeof e.type !== "string" ||
					!Object.hasOwn(entryTypes, e.type) ||
					!validLearningId(e.id) ||
					!validLearningId(e.timestamp) ||
					parents.has(e.id) ||
					(e.parentId !== null && (!validLearningId(e.parentId) || !parents.has(e.parentId))) ||
					(e.activeLeafId !== undefined &&
						e.activeLeafId !== null &&
						(!validLearningId(e.activeLeafId) || (e.activeLeafId !== e.id && !parents.has(e.activeLeafId))))
				)
					throw new Error("invalid_source");
				if (e.type === "message") validateMessage(e.message);
				const entry = e as unknown as SessionEntry;
				const parent = entry.parentId === null ? undefined : parents.get(entry.parentId);
				const depth = (parent?.depth ?? -1) + 1;
				const branch = firstChild.has(entry.parentId) ? entry.id : (parent?.branch ?? "main");
				firstChild.add(entry.parentId);
				parents.set(entry.id, { parent: entry.parentId, depth, branch });
				if (depth >= w.start && depth <= w.end) window.set(entry.id, entry);
				leaf = sessionEntryLeafId(entry);
			}
			buffer.copyWithin(0, start, length);
			length -= start;
		}
		if (length !== 0 || !header) throw new Error("invalid_source");
		const after = await fd.stat({ bigint: true });
		const named = await fs.promises.lstat(w.locator, { bigint: true });
		if (
			checkSource(named) !== w.sourceId ||
			checkSource(after) !== w.sourceId ||
			before.size !== after.size ||
			before.ctimeNs !== after.ctimeNs
		)
			throw new Error("invalid_source");
		check();
	} finally {
		await fd.close();
	}
	const entries: SessionEntry[] = [];
	if (leaf === null || parents.get(leaf)?.branch !== w.branchId) throw new Error("invalid_source");
	for (let cursor: string | null = leaf; cursor !== null;) {
		check();
		const node: { parent: string | null; depth: number } = parents.get(cursor)!;
		if (node.depth <= w.end) {
			const entry = window.get(cursor)!;
			if (
				(node.depth === w.end && cursor !== w.lastId) ||
				(node.depth === w.start && cursor !== w.firstId) ||
				tag(key, w, node.depth, entry) !==
					w.proof.slice((node.depth - w.start) * 64, (node.depth - w.start + 1) * 64)
			)
				throw new Error("invalid_source");
			entries[node.depth] = entry;
		}
		if (node.depth === w.start) break;
		cursor = node.parent;
	}
	if (!entries[w.start] || !entries[w.end]) throw new Error("invalid_source");
	return entries;
}
