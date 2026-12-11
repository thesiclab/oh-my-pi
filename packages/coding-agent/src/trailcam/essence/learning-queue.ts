import { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";
import { assertOwnerPrivateDir } from "../../utils/owner-private-dir";
import type { LearningInterval } from "./learning-slice";

export interface BranchKey {
	storeId: string;
	profileId: string;
	sessionId: string;
	branchId: string;
}
export interface RangeRef extends BranchKey, LearningInterval {
	/** Local session repository locator; never sent to the model. */
	locator: string;
	revision: string;
}
export interface Work extends RangeRef {
	id: number;
	version: number;
}
export type Failure =
	| "invalid_source"
	| "message_too_large"
	| "provider_failure"
	| "invalid_output"
	| "consent_changed"
	| "conflict"
	| "unavailable";
const cols = "id, version, storeId,profileId,sessionId,branchId,locator,revision,start,end,firstId,lastId";

/** A single profile owns this queue outside its portable Essence store. No inference payloads or credentials. */
export class LearningQueue implements Disposable {
	#db: Database;
	constructor(profileDir: string) {
		const dir = path.join(profileDir, "essence-learning");
		fs.mkdirSync(dir, { mode: 0o700, recursive: true });
		assertOwnerPrivateDir(dir, "Essence learning queue");
		const file = path.join(dir, "queue.sqlite");
		const fd = fs.openSync(
			file,
			fs.constants.O_CREAT | fs.constants.O_RDWR | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK,
			0o600,
		);
		try {
			const st = fs.fstatSync(fd);
			if (!st.isFile() || st.nlink !== 1 || st.uid !== process.getuid?.() || st.mode & 0o077)
				throw new Error("unsafe_queue");
			this.#db = new Database(file, { strict: true });
		} finally {
			fs.closeSync(fd);
		}
		this.#db.exec(`PRAGMA busy_timeout=150; PRAGMA synchronous=FULL;
		CREATE TABLE IF NOT EXISTS control(singleton INTEGER PRIMARY KEY CHECK(singleton=1), revision TEXT NOT NULL, paused INTEGER NOT NULL, generation INTEGER NOT NULL);
		CREATE TABLE IF NOT EXISTS work(id INTEGER PRIMARY KEY AUTOINCREMENT, version INTEGER NOT NULL DEFAULT 1,
		storeId TEXT NOT NULL,profileId TEXT NOT NULL,sessionId TEXT NOT NULL,branchId TEXT NOT NULL,locator TEXT NOT NULL,
		revision TEXT NOT NULL,start INTEGER NOT NULL,end INTEGER NOT NULL,firstId TEXT NOT NULL,lastId TEXT NOT NULL,
		state TEXT NOT NULL,reason TEXT);
		CREATE INDEX IF NOT EXISTS queue_ready ON work(revision,state,id);`);
	}
	[Symbol.dispose](): void {
		this.#db.close();
	}
	/** Called only with the authoritative persisted consent; an epoch never repeats, even after changing back. */
	bind(revision: string): void {
		this.#db
			.transaction(() => {
				this.#db.run("DELETE FROM work WHERE revision != ?", [revision]);
				this.#db.run(
					"INSERT INTO control VALUES(1,?,0,1) ON CONFLICT(singleton) DO UPDATE SET revision=excluded.revision, paused=0, generation=generation+1 WHERE revision != excluded.revision",
					[revision],
				);
			})
			.immediate();
	}
	captureGeneration(revision: string): number | undefined {
		return this.#db
			.query<{ generation: number }, [string]>("SELECT generation FROM control WHERE revision=? AND paused=0")
			.get(revision)?.generation;
	}
	active(revision: string): boolean {
		return !!this.#db.query("SELECT 1 FROM control WHERE singleton=1 AND revision=? AND paused=0").get(revision);
	}
	/** Observe the new suffix identified by the session's activation-local admission floor. Exact replays are inert. */
	enqueue(ref: RangeRef, idAt: (n: number) => string): void {
		this.#db
			.transaction(() => {
				if (!this.active(ref.revision)) return;
				const previous = this.#db
					.query<{ id: number; end: number; state: string }, string[]>(
						"SELECT id,end,state FROM work WHERE revision=? AND storeId=? AND profileId=? AND sessionId=? AND branchId=? ORDER BY end DESC LIMIT 1",
					)
					.get(ref.revision, ref.storeId, ref.profileId, ref.sessionId, ref.branchId);
				if (previous && previous.end >= ref.end) return;
				if (previous && previous.end + 1 >= ref.start && previous.state === "ready") {
					this.#db.run("UPDATE work SET end=?, lastId=?, version=version+1 WHERE id=?", [
						ref.end,
						ref.lastId,
						previous.id,
					]);
					return;
				}
				this.#insert(ref, previous ? Math.max(ref.start, previous.end + 1) : ref.start, idAt);
			})
			.immediate();
	}
	#insert(ref: RangeRef, start: number, idAt: (n: number) => string): void {
		this.#db.run(
			"INSERT INTO work(storeId,profileId,sessionId,branchId,locator,revision,start,end,firstId,lastId,state) VALUES(?,?,?,?,?,?,?,?,?,?,'ready')",
			[
				ref.storeId,
				ref.profileId,
				ref.sessionId,
				ref.branchId,
				ref.locator,
				ref.revision,
				start,
				ref.end,
				idAt(start),
				ref.lastId,
			],
		);
	}
	next(revision: string): Work | null {
		return this.#db
			.query<Work, [string]>(`SELECT ${cols} FROM work WHERE revision=? AND state='ready' ORDER BY id LIMIT 1`)
			.get(revision);
	}
	list(revision: string, state: "ready" | "attempted" | "failed" = "ready"): Work[] {
		return this.#db
			.query<Work, [string, string]>(`SELECT ${cols} FROM work WHERE revision=? AND state=? ORDER BY id`)
			.all(revision, state);
	}
	/** Atomically split a reference before preparation. No partially covered input can accidentally be sent. */
	split(work: Work, intervals: readonly LearningInterval[]): void {
		this.#db
			.transaction(() => {
				if (!this.#transition(work, "ready", "done")) return;
				for (const i of intervals) this.#insert({ ...work, ...i }, i.start, () => i.firstId);
			})
			.immediate();
	}
	#transition(w: Work, from: string, to: string, reason: string | null = null): boolean {
		return (
			this.#db.run(
				"UPDATE work SET state=?, reason=?, version=version+1 WHERE id=? AND version=? AND revision=? AND state=? AND EXISTS(SELECT 1 FROM control WHERE revision=? AND paused=0)",
				[to, reason, w.id, w.version, w.revision, from, w.revision],
			).changes === 1
		);
	}
	/** No persistent claim during read-only preparation. The single winner marks attempted BEFORE actual transmission. */
	attempt(w: Work): Work | undefined {
		return this.#transition(w, "ready", "attempted") ? { ...w, version: w.version + 1 } : undefined;
	}
	current(w: Work): boolean {
		return !!this.#db
			.query(
				"SELECT 1 FROM work JOIN control ON control.revision=work.revision WHERE id=? AND version=? AND work.revision=? AND state='attempted' AND paused=0",
			)
			.get(w.id, w.version, w.revision);
	}
	finish(w: Work, from: "ready" | "attempted", reason?: Failure): boolean {
		return this.#transition(w, from, reason ? "failed" : "done", reason ?? null);
	}
	pause(revision: string, paused: boolean): void {
		this.#db
			.transaction(() => {
				this.#db.run("UPDATE control SET paused=?, generation=generation+1 WHERE revision=?", [
					Number(paused),
					revision,
				]);
				if (paused)
					this.#db.run("UPDATE work SET version=version+1 WHERE revision=? AND state IN ('ready','attempted')", [
						revision,
					]);
			})
			.immediate();
	}
	cancel(revision: string): number {
		return this.#db.run(
			"UPDATE work SET state='cancelled',version=version+1 WHERE revision=? AND state IN ('ready','attempted','failed')",
			[revision],
		).changes;
	}
	retry(w: Work): boolean {
		return this.#transition(w, "failed", "ready") || this.#transition(w, "attempted", "ready");
	}
	counts(revision: string): { state: string; reason: string | null; count: number }[] {
		return this.#db
			.query<{ state: string; reason: string | null; count: number }, [string]>(
				"SELECT state,reason,count(*) AS count FROM work WHERE revision=? GROUP BY state,reason",
			)
			.all(revision);
	}
}
