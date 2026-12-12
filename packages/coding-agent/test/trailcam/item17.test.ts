import { expect, test } from "bun:test";
import { runGuard } from "../../../../extensions/item17/guard";
import { guardTargets, parkedNote } from "../../../../extensions/item17/index";
import type { ExtensionCornerCard } from "../../src/extensibility/extensions/types";
import {
	approvalsText,
	asking,
	monitor,
	OperatorQueue,
	type Queue,
	reading,
} from "../../../../extensions/item17/indicator";

const origin = "https://approval.example.org";
const windowReview = {
	id: "q20261210150000-00000001",
	who: "job:publisher",
	operation: "POST /items/42",
	tier: "window",
} as const;
const touch = {
	...windowReview,
	id: "q20261210150100-00000002",
	who: "job:backup",
	operation: "rotate_archive",
	tier: "touch",
} as const;
const snapshot = (...reviews: Queue["reviews"]): Queue => ({
	at: Math.floor(Date.now() / 1000),
	window_until: null,
	reviews,
});

test("only fresh, complete snapshots can offer an action", () => {
	const q = { ...snapshot(windowReview), v: 1, ok: true };
	expect(reading(q)?.reviews).toEqual([windowReview]);
	for (const data of [
		{ ...q, at: q.at - 61 },
		{ ...q, reviews: [touch, touch] },
		{ ...q, reviews: [{ ...touch, tier: "free" }] },
		{
			...q,
			reviews: [{ ...touch, operation: "bad\\u001b".replace("\\u001b", "\x1b") }],
		},
		{ ...q, reviews: [{ ...touch, id: "//elsewhere" }] },
	])
		expect(reading(data)).toBeUndefined();
	expect(approvalsText(snapshot())).toContain("nothing waits");
	expect(approvalsText(snapshot(touch))).toBe(
		"Item 17: 1 waiting. Window closed.\njob:backup · touch · rotate_archive",
	);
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

test("the key's current job comes only from a fresh, well-formed signers.json", () => {
	const at = Math.floor(Date.now() / 1000);
	const doc = { v: 1, at, yubikey: "qwoyn", asking: { what: "approval", request: touch.id, text: "rotate_archive" } };
	expect(asking(doc)).toEqual({ what: "approval", request: touch.id, text: "rotate_archive" });
	expect(asking({ ...doc, asking: { what: "sas_on", request: null, text: "Sas Mode on" } })?.text).toBe("Sas Mode on");
	for (const bad of [
		{ ...doc, at: at - 61 },
		{ ...doc, asking: null },
		{ ...doc, asking: { ...doc.asking, what: "root" } },
		{ ...doc, asking: { ...doc.asking, request: "//elsewhere" } },
		{ ...doc, asking: { ...doc.asking, text: "a\nb" } },
	])
		expect(asking(bad)).toBeUndefined();
});

test("cards: the key's request asks for a touch, others wait, and a request that leaves shows its result", async () => {
	const drawn: (readonly ExtensionCornerCard[] | undefined)[] = [];
	const states = new Map<string, unknown>([
		[touch.id, { v: 1, ok: true, request: touch.id, state: "granted" }],
		[windowReview.id, { v: 1, ok: true, request: windowReview.id, state: "refused" }],
	]);
	const q = new OperatorQueue(
		{ setStatus() {}, notify() {}, setCornerCards: (_key, cards) => drawn.push(cards) },
		async id => states.get(id),
	);
	const texts = () => drawn.at(-1)?.map(c => c.text);
	try {
		q.update(snapshot(touch, windowReview), { what: "approval", request: touch.id, text: "rotate_archive" });
		expect(texts()).toEqual(["rotate_archive — touch YubiKey", "POST /items/42 — waiting"]);
		expect(q.showing).toBe(touch.id);
		const before = drawn.length;
		q.update(snapshot(touch, windowReview), { what: "approval", request: touch.id, text: "rotate_archive" });
		expect(drawn.length).toBe(before); // unchanged cards are not redrawn
		q.update(snapshot(windowReview));
		await Bun.sleep(0);
		expect(texts()).toEqual(["rotate_archive — approved", "POST /items/42 — waiting"]);
		expect(drawn.at(-1)?.[0].tone).toBe("success");
		q.update(snapshot());
		await Bun.sleep(0);
		expect(texts()).toEqual(["POST /items/42 — refused", "rotate_archive — approved"]);
		q.update(undefined); // unavailable is never a result
		await Bun.sleep(0);
		expect(texts()).toEqual(["POST /items/42 — refused", "rotate_archive — approved"]);
	} finally {
		q.stop();
	}
	expect(drawn.at(-1)).toBeUndefined();
});

test("/sas on asks the service to use the desk YubiKey and shows the result; /sas off needs no touch", async () => {
	const calls: unknown[] = [];
	const drawn: (readonly ExtensionCornerCard[] | undefined)[] = [];
	const touched = Promise.withResolvers<unknown>();
	const m = monitor(
		origin,
		{ setStatus() {}, notify() {}, setCornerCards: (_key, cards) => drawn.push(cards) },
		async (_origin, op) => {
			calls.push(op);
			if (op === "reviews") return { ...snapshot(), ok: true, v: 1 };
			if (op === "sas/keys")
				return {
					v: 1,
					ok: true,
					credentials: [
						{ id: "phone-credential-0001", label: "phone", policy: "web-fingerprint-only" },
						{ id: "desk-credential-00001", label: "desk", policy: "desk-touch" },
					],
				};
			if (op === "sas/off") return { v: 1, ok: true };
			return touched.promise;
		},
	);
	const texts = () => drawn.at(-1)?.map(c => c.text);
	try {
		const on = m.sas(true);
		await Bun.sleep(0);
		await Bun.sleep(0);
		expect(texts()).toEqual(["Sas Mode on — touch YubiKey"]);
		await m.sas(true); // one at a time
		touched.resolve({ v: 1, ok: true });
		await on;
		expect(texts()).toEqual(["Sas Mode on"]);
		await m.sas(false);
		expect(texts()).toEqual(["Sas Mode off", "Sas Mode on"]);
		expect(calls.filter(c => c !== "reviews")).toEqual(["sas/keys", { sasDesk: "desk-credential-00001" }, "sas/off"]);
	} finally {
		m.stop();
	}
});

test("MCP output cannot override a trusted tier, invent ownership, or select a ceremony URL", () => {
	const answer = `HTTP 423: github-pr-merge: window required; ${origin}/r/${touch.id}`;
	expect(parkedNote(answer, origin, [touch])).toBeUndefined();
	const actual = `Cloudflare approval required: ${origin}/r/${touch.id}; after approval, retry the same arguments`;
	const note = parkedNote(actual, origin, [touch]);
	expect(note).toContain(`pending touch request`);
	expect(note).toContain("approves or refuses it in Trailcam");
	expect(note).not.toContain("https:");
	expect(note).not.toContain("this call is waiting");
	expect(parkedNote(actual, origin, [])).toBeUndefined();
	expect(parkedNote(actual.replace(origin, "https://evil.example"), origin, [touch])).toBeUndefined();
	expect(parkedNote(actual.replace(touch.id, `${touch.id}/../`), origin, [touch])).toBeUndefined();
});

test("the window shortcut requests a ceremony once, not a grant; the open window needs no second request", async () => {
	const calls: string[] = [];
	const started = Promise.withResolvers<unknown>();
	const m = monitor(origin, { setStatus() {}, notify() {}, setCornerCards() {} }, async (_origin, route) => {
		calls.push(typeof route === "string" ? route : "tier/begin");
		return route === "reviews" ? { ...snapshot(), ok: true, v: 1 } : started.promise;
	});
	try {
		const first = m.requestWindow();
		await m.requestWindow();
		started.resolve({ v: 1, ok: true, request: touch.id });
		await first;
		expect(m.queue.current?.window_until).toBeNull();
		m.queue.update({
			...snapshot(),
			window_until: Math.floor(Date.now() / 1000) + 3600,
		});
		await m.requestWindow();
		expect(calls).toEqual(["reviews", "window/begin"]);
	} finally {
		m.stop();
	}
});

test("the guard sees every member of a Read list and refuses URL-addressed writes", () => {
	expect(guardTargets("Read", { path: "a.ts;/etc/shadow:1-2" }, () => ["/w/a.ts"])).toEqual({
		paths: ["/w/a.ts", "a.ts", "/etc/shadow:1-2"],
	});
	expect(guardTargets("Write", { path: "conflict://*" }, () => ["/w/x"])).toEqual({
		block: "Item 17 cannot check which files a URL-addressed write changes; write the file by path.",
	});
	expect(guardTargets("Edit", { path: "b.ts" }, () => [])).toEqual({
		block: "Item 17 could not identify the write targets.",
	});
	expect(guardTargets("Write", { path: "b.ts" }, () => ["/w/b.ts"])).toEqual({
		paths: ["/w/b.ts"],
	});
	expect(guardTargets("Bash", { command: "ls" }, undefined)).toEqual({
		paths: [],
	});
});

test("the guard lets a Write message an agent:// URL but still refuses other URL-addressed writes", () => {
	expect(guardTargets("Write", { path: "agent://Worker", content: "hi" }, () => [])).toEqual({ paths: [] });
	expect(guardTargets("Edit", { path: "agent://Worker" }, () => [])).toEqual({
		block: "Item 17 cannot check which files a URL-addressed write changes; write the file by path.",
	});
	expect(guardTargets("Write", { path: "local://agent://x" }, () => ["/w/x"])).toEqual({
		block: "Item 17 cannot check which files a URL-addressed write changes; write the file by path.",
	});
});
