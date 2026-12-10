import { expect, test } from "bun:test";
import { runGuard } from "../../../../extensions/item17/guard";
import { guardTargets, parkedNote } from "../../../../extensions/item17/index";
import { approvalsText, reading } from "../../../../extensions/item17/indicator";

const origin = "https://approval.example.org";
const red = {
	v: 1,
	state: "red",
	request: null,
	since: 800,
	at: 1000,
	text: "Open the window",
	touch: "desk",
	waiting: ["q20261210150000-00000001"],
};

test("a folded window has no request id; updates to the batch replace the outstanding question", () => {
	const q = reading(red, origin, 1001).question;
	expect(q?.page).toBe(`${origin}/`);
	expect(q?.title).toContain("desk key");
	expect(reading({ ...red, at: 1001 }, origin, 1001).question?.key).toBe(q?.key);
	expect(reading({ ...red, waiting: [] }, origin, 1001).question?.key).not.toBe(q?.key);
});

test("an expired heartbeat, malformed id or terminal control cannot offer an approval action", () => {
	for (const data of [
		{ ...red, at: 939 },
		{ ...red, request: "//elsewhere.example" },
		{ ...red, text: "x\x1b[2J" },
		{ ...red, state: "grey" },
	]) {
		expect(reading(data, origin, 1000).question).toBeUndefined();
	}
});

test("a denied hook or a broken guard blocks instead of running the tool or leaking its output", async () => {
	const guard =
		"const {tool_name} = JSON.parse(await Bun.stdin.text()); if (tool_name === 'Bash') process.stdout.write(JSON.stringify({hookSpecificOutput:{hookEventName:'PreToolUse',permissionDecision:'deny',permissionDecisionReason:'Window closed'}}));";
	const cmd = [process.execPath, "-e", guard];
	const signal = AbortSignal.timeout(4000);
	expect(await runGuard(cmd, import.meta.dir, { tool_name: "Bash" }, signal)).toBe("Window closed");
	expect(await runGuard(cmd, import.meta.dir, { tool_name: "Read" }, signal)).toBeUndefined();
	for (const script of [
		'process.stdout.write("private output")',
		'process.stderr.write("private output");process.exit(2)',
	]) {
		expect(await runGuard([process.execPath, "-e", script], import.meta.dir, {}, signal)).toMatch(
			/^Item 17 guard unavailable/,
		);
	}
});

test("the status line counts waiting requests and says whether the window is open", () => {
	const r = reading({ ...red, more: 2, window_until: 5000 }, origin, 1001);
	expect(r.status).toMatch(/^Item 17: ⏳ 3 approvals waiting · window open until \d\d:\d\d · Open the window$/);
	expect(reading(red, origin, 1001).status).toBe("Item 17: ⏳ 1 approval waiting · window closed · Open the window");
	const green = reading({ ...red, state: "green", text: "Window open until 17:02", window_until: 5000 }, origin, 1001);
	expect(green.status).toBe("Item 17: Window open until 17:02");
	expect(green.queue?.count).toBe(0);
	expect(green.question).toBeUndefined();
});

test("/approvals lists each waiting request with its page and never offers to approve", () => {
	const r = reading(
		{ ...red, request: "q20261210150000-00000001", more: 1, waiting: ["q20261210150000-00000001", "q20261210150100-00000002"] },
		origin,
		1001,
	);
	const text = approvalsText(r.queue, 1001);
	expect(text).toContain("2 approvals waiting. Window closed.");
	expect(text).toContain(`Oldest: Open the window — ${origin}/r/q20261210150000-00000001`);
	expect(text).toContain(`• q20261210150100-00000002 — ${origin}/r/q20261210150100-00000002`);
	expect(text).toContain("Trailcam only shows requests");
	expect(approvalsText(undefined)).toContain("unavailable");
	expect(approvalsText(reading({ ...red, state: "green", text: "Window closed" }, origin, 1001).queue, 1001)).toBe(
		"Item 17: nothing waits for approval. Window closed.",
	);
});

test("a parked gate answer becomes plain words only for a request that is really waiting", () => {
	const id = "q20261210150000-0000abcd";
	const waiting = new Set([id]);
	const answer = `HTTP 423: github-pr-merge: window required; ${origin}/r/${id}`;
	expect(parkedNote(answer, origin, waiting)).toBe(
		`Item 17: this call is waiting for approval (github-pr-merge, window). The operator needs to open the approval window at ${origin}/r/${id}, then the call can be run again. Do not retry another way.`,
	);
	expect(parkedNote(answer.replace("window required", "touch required"), origin, waiting)).toContain("one touch");
	expect(parkedNote(answer, origin, new Set())).toBeUndefined();
	expect(parkedNote(answer.replace(origin, "https://evil.example"), origin, waiting)).toBeUndefined();
	expect(parkedNote(answer.replace(origin, `${origin}/r/x`), origin, waiting)).toBeUndefined();
	expect(parkedNote(`${answer}/../../elsewhere`, origin, waiting)).toBeUndefined();
	expect(parkedNote("ordinary output", origin, waiting)).toBeUndefined();
});

test("a malformed part makes the reading unknown instead of a confident queue or action", () => {
	for (const data of [
		{ ...red, waiting: ["q20261210150000-00000001", "nope"] },
		{ ...red, state: "green", request: "nope" },
		{ ...red, window_until: "soon" },
		{ ...red, waiting: "q20261210150000-00000001" },
	]) {
		const r = reading(data, origin, 1001);
		expect(r.question).toBeUndefined();
		expect(r.queue).toBeUndefined();
		expect(r.status).toBe("Item 17: approval state unavailable");
	}
});

test("/approvals refuses a stale reading, says when the list is cut, and names the desk key only for desk requests", () => {
	const q = reading({ ...red, touch: "page" }, origin, 1001).queue;
	expect(approvalsText(q, 1001)).toContain("Approve on the approval page; Trailcam");
	expect(approvalsText(q, 1001)).not.toContain("desk key");
	expect(approvalsText(q, 1000 + 61)).toContain("unavailable");
	const many = Array.from({ length: 53 }, (_, i) => `q20261210150000-${String(i).padStart(8, "0")}`);
	expect(approvalsText(reading({ ...red, waiting: many, more: 52 }, origin, 1001).queue, 1001)).toContain(
		"…and 3 more not listed here",
	);
});

test("the guard sees every member of a Read list and refuses URL-addressed writes", () => {
	expect(guardTargets("Read", { path: "a.ts;/etc/shadow:1-2" }, () => ["/w/a.ts"])).toEqual({
		paths: ["/w/a.ts", "a.ts", "/etc/shadow:1-2"],
	});
	expect(guardTargets("Write", { path: "conflict://*" }, () => ["/w/x"])).toEqual({
		block: "Item 17 cannot check which files a URL-addressed write changes; write the file by path.",
	});
	expect(guardTargets("Edit", { path: "b.ts" }, () => [])).toEqual({ block: "Item 17 could not identify the write targets." });
	expect(guardTargets("Write", { path: "b.ts" }, () => ["/w/b.ts"])).toEqual({ paths: ["/w/b.ts"] });
	expect(guardTargets("Bash", { command: "ls" }, undefined)).toEqual({ paths: [] });
});
