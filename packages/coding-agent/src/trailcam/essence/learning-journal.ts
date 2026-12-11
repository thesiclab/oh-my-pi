import * as fs from "node:fs";
import { sessionEntryLeafId, type SessionEntry, type SessionHeader } from "../../session/session-entries";
import { visitEntriesFromFileStream } from "../../session/session-loader";
import type { ReadonlySessionManager } from "../../session/session-manager";
import type { LearningQueue, Work } from "./learning-queue";
import { eligible } from "./learning-slice";

export function learningSession(header: SessionHeader | null | undefined): boolean {
	return (
		!!header &&
		(!header.parentSession || ["fork", "rewind", "retry", "edit", "transfer"].some(t => t === header.forkTrigger))
	);
}
/** The main continuation through each fork keeps its identity. Only a distinct child starts a new branch key. */
function branchKey(branch: readonly SessionEntry[], entries: readonly SessionEntry[]): string {
	const firstChild = new Map<string | null, string>();
	for (const e of entries) if (!firstChild.has(e.parentId)) firstChild.set(e.parentId, e.id);
	for (let i = branch.length - 1; i >= 0; i--)
		if (firstChild.get(branch[i].parentId) !== branch[i].id) return branch[i].id;
	return "main";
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
	): void {
		const locator = manager.getSessionFile();
		if (!locator || !learningSession(manager.getHeader())) return;
		const stat = fs.lstatSync(locator, { throwIfNoEntry: false });
		if (!stat?.isFile() || stat.uid !== process.getuid?.() || fs.realpathSync.native(locator) !== locator) return;
		const entries = manager.getEntries(),
			generation = queue.captureGeneration(revision);
		const from = this.#count;
		if (entries.some(e => e.type === "session_init")) return;
		if (
			generation !== undefined &&
			generation === this.#generation &&
			(!from || entries[from - 1]?.id === this.#tail) &&
			entries.length > from
		) {
			const branch = manager.getBranch(),
				fresh = new Set<string>();
			for (let i = from; i < entries.length; i++) fresh.add(entries[i].id);
			const branchId = branchKey(branch, entries),
				sessionId = manager.getSessionId();
			for (let i = 0; i < branch.length;) {
				if (!fresh.has(branch[i].id)) {
					i++;
					continue;
				}
				let start = i,
					end = -1;
				while (i < branch.length && fresh.has(branch[i].id)) {
					if (eligible(branch[i])) {
						if (end < 0) start = i;
						end = i;
					}
					i++;
				}
				if (end < 0) continue;
				queue.enqueue(
					{
						locator,
						storeId,
						profileId,
						sessionId,
						branchId,
						revision,
						start,
						end,
						firstId: branch[start].id,
						lastId: branch[end].id,
					},
					n => branch[n].id,
				);
			}
		}
		this.#count = entries.length;
		this.#tail = entries.at(-1)?.id;
		this.#generation = generation;
	}
}

/** Never reopen a writable SessionManager, visit an artifact, or load a projection. Only entry metadata
 * before/after the requested ordinals is retained. Verify the interval remains on the active branch. */
export async function readLearningRange(w: Work): Promise<SessionEntry[]> {
	const st = await fs.promises.lstat(w.locator);
	if (!st.isFile() || st.uid !== process.getuid?.() || fs.realpathSync.native(w.locator) !== w.locator)
		throw new Error("invalid_source");
	const parents = new Map<string, { parent: string | null; depth: number }>();
	const window = new Map<string, SessionEntry>();
	let header = false,
		leaf: string | null = null;
	await visitEntriesFromFileStream(
		w.locator,
		e => {
			if (e.type === "session") {
				if (header || e.id !== w.sessionId || !learningSession(e)) throw new Error("invalid_source");
				header = true;
				return;
			}
			if (!header || e.type === "session_init" || parents.has(e.id)) throw new Error("invalid_source");
			const depth = e.parentId === null ? 0 : (parents.get(e.parentId)?.depth ?? -2) + 1;
			if (depth < 0) throw new Error("invalid_source");
			parents.set(e.id, { parent: e.parentId, depth });
			if (depth >= w.start && depth <= w.end) window.set(e.id, e);
			leaf = sessionEntryLeafId(e);
		},
		{
			throwIfMissing: true,
			onMalformedRecord() {
				throw new Error("invalid_source");
			},
		},
	);
	const entries: SessionEntry[] = [];
	let cursor: string | null = leaf;
	while (cursor !== null) {
		const node = parents.get(cursor);
		if (!node) throw new Error("invalid_source");
		if ((node.depth === w.end && cursor !== w.lastId) || (node.depth === w.start && cursor !== w.firstId))
			throw new Error("invalid_source");
		if (node.depth >= w.start && node.depth <= w.end) entries[node.depth] = window.get(cursor)!;
		if (node.depth <= w.start) break;
		cursor = node.parent;
	}
	if (!entries[w.end] || !entries[w.start]) throw new Error("invalid_source");
	return entries;
}
