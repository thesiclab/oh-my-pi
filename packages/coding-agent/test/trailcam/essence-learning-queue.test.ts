import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { LearningQueue, type RangeRef } from "../../src/trailcam/essence/learning-queue";

let root: string;
const ref: RangeRef = {
	revision: "r",
	storeId: "s",
	profileId: "p",
	sessionId: "session",
	branchId: "main",
	locator: "session.jsonl",
	firstId: "a",
	lastId: "b",
	start: 0,
	end: 1,
};
const idAt = (i: number) => "abcd"[i];
beforeEach(() => {
	root = fs.mkdtempSync(path.join(os.tmpdir(), "tc-learning-"));
});
afterEach(() => {
	fs.rmSync(root, { recursive: true, force: true });
});

test("overlapping compact/end coalesce; simultaneous drainers cannot send twice", () => {
	using first = new LearningQueue(root),
		second = new LearningQueue(root);
	first.bind("r");
	first.enqueue(ref, idAt);
	const stale = second.list("r")[0];
	first.enqueue({ ...ref, start: 1, end: 2, firstId: "b", lastId: "c" }, idAt);
	expect(second.attempt(stale)).toBeUndefined();
	const [a] = first.list("r"),
		[b] = second.list("r");
	expect([a.start, a.end, a.firstId, a.lastId]).toEqual([0, 2, "a", "c"]);
	expect(first.attempt(a)).toBeDefined();
	expect(second.attempt(b)).toBeUndefined();
	second.enqueue({ ...ref, start: 1, end: 3, firstId: "b", lastId: "d" }, idAt);
	expect(second.list("r").map(w => [w.firstId, w.lastId])).toEqual([["d", "d"]]);
});

test("a killed sender preserves unsent work but never automatically redelivers a possibly transmitted range", async () => {
	{
		using q = new LearningQueue(root);
		q.bind("r");
		q.enqueue(ref, idAt);
		// The rows are separated so the ready suffix is not coalesced into the attempted range.
		q.enqueue({ ...ref, start: 3, end: 3, firstId: "d", lastId: "d" }, idAt);
	}
	const module = new URL("../../src/trailcam/essence/learning-queue.ts", import.meta.url).href;
	const crash = Bun.spawn(
		[
			process.execPath,
			"-e",
			`
    import { LearningQueue } from ${JSON.stringify(module)};
    const q = new LearningQueue(process.argv[1]);
    if (!q.attempt(q.next("r"))) process.exit(1);
    process.kill(process.pid, "SIGKILL");
  `,
			root,
		],
		{ stdout: "ignore", stderr: "pipe" },
	);
	await crash.exited;
	expect(crash.signalCode).toBe("SIGKILL");
	using q = new LearningQueue(root);
	q.bind("r");
	expect(q.list("r").map(w => w.firstId)).toEqual(["d"]);
	expect(q.list("r", "attempted").map(w => w.firstId)).toEqual(["a"]);
});

test("revoking or replacing consent and pause/cancel fence late results from other processes", () => {
	using q = new LearningQueue(root),
		other = new LearningQueue(root);
	q.bind("r");
	q.enqueue(ref, idAt);
	const w = q.attempt(q.list("r")[0])!;
	other.pause("r", true);
	other.pause("r", false);
	expect(q.current(w)).toBeFalse();
	expect(q.finish(w, "attempted")).toBeFalse();
	other.cancel("r");
	q.enqueue(ref, idAt);
	expect(q.list("r")).toEqual([]);
	other.bind("new");
	q.enqueue(ref, idAt);
	expect(q.list("r")).toEqual([]);
});
