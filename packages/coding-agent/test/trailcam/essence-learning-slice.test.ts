import { expect, test } from "bun:test";
import type { UserMessage } from "@oh-my-pi/pi-ai";
import type { SessionMessageEntry } from "../../src/session/session-entries";
import { learningSlices } from "../../src/trailcam/essence/learning-slice";

function user(id: string, content: string, fields?: Partial<UserMessage>): SessionMessageEntry {
	return {
		type: "message",
		id,
		parentId: null,
		timestamp: "",
		message: {
			role: "user",
			attribution: "user",
			content,
			timestamp: 0,
			...fields,
		},
	};
}

test("learning uses visible human text rather than expanded attachments, secret chips or hidden steers", () => {
	const branch = [
		user("before", "old conversation"),
		user("input", "expanded attachment or secret", {
			richText: [
				"Keep replies short",
				{ type: "paste", n: 1, content: "attachment body" },
				{ type: "secret", id: "credential-name" },
			],
		}),
		user("notice", "hidden continuation", { synthetic: true }),
		user("parent", "private parent steer", {
			parentIrc: { from: "parent", body: "private parent steer" },
		}),
	];
	expect([...learningSlices(branch, 1, 3)]).toEqual([
		{
			start: 1,
			end: 1,
			firstId: "input",
			lastId: "input",
			messages: [{ role: "user", text: "Keep replies short  " }],
		},
	]);
});

test("oversized and JSON-escaped messages cannot swallow later eligible ranges", () => {
	const branch = [
		user("a", "a"),
		user("large", "漢".repeat(5500)),
		user("escaped", "\u0000".repeat(4200)),
		user("b", "b"),
	];
	const slices = [...learningSlices(branch, 0, 3)];
	expect(slices.map(s => [s.firstId, s.lastId, "reason" in s ? s.reason : s.messages.map(m => m.text)])).toEqual([
		["a", "a", ["a"]],
		["large", "large", "message_too_large"],
		["escaped", "escaped", "message_too_large"],
		["b", "b", ["b"]],
	]);
});
