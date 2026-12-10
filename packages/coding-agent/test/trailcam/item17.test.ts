import { expect, test } from "bun:test";
import { runGuard } from "../../../../extensions/item17/guard";
import { reading } from "../../../../extensions/item17/indicator";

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
