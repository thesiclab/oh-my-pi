import { afterEach, beforeEach, expect, test } from "bun:test";
import { buildModel } from "@oh-my-pi/pi-catalog/build";
import { runSynthesis } from "../../src/trailcam/essence/learning-provider";

let server: Bun.Server<undefined>;
let bodies: string[];
let parts: object[];
const requestHash = "a".repeat(64);
const proposal = JSON.stringify({ schemaVersion: 1, requestHash, edits: [] });
beforeEach(() => {
	bodies = [];
	parts = [{ delta: { content: proposal }, finish_reason: "stop" }];
	server = Bun.serve({
		hostname: "127.0.0.1",
		port: 0,
		async fetch(req) {
			bodies.push(await req.text());
			return new Response(
				parts
					.map(
						p =>
							`data: ${JSON.stringify({ id: "r", object: "chat.completion.chunk", model: "fixture", choices: [{ index: 0, ...p }] })}\n\n`,
					)
					.join("") + "data: [DONE]\n\n",
				{ headers: { "content-type": "text/event-stream" } },
			);
		},
	});
});
afterEach(() => server.stop(true));
function input() {
	const baseUrl = `${server.url.origin}/v1`;
	const model = buildModel({
		api: "openai-completions",
		id: "fixture",
		provider: "local-fixture",
		name: "Fixture",
		baseUrl,
		input: ["text"],
		reasoning: false,
		contextWindow: 16384,
		maxTokens: 4096,
		cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	});
	return {
		model,
		call: {
			provider: model.provider,
			model: model.id,
			origin: server.url.origin,
			system: "System text",
			prompt: JSON.stringify({ requestHash, excerpt: "Selected excerpt" }),
			signal: new AbortController().signal,
		},
	};
}
test("preview is offline and byte-identical to the one authorized, tool-free POST", async () => {
	const { model, call } = input();
	const preview = await runSynthesis(model, "fixture", call);
	if (preview.kind !== "preview") throw new Error("expected preview");
	expect(bodies).toEqual([]);
	await expect(runSynthesis(model, "fixture", { ...call, claim: async () => false })).rejects.toThrow(
		"consent_changed",
	);
	expect(bodies).toEqual([]);
	await expect(
		runSynthesis(model, "fixture", {
			...call,
			expected: preview.payload,
			claim: send => send(),
		}),
	).resolves.toEqual({ kind: "output", output: proposal });
	expect(bodies).toEqual([preview.payload.body]);
	const request = JSON.parse(bodies[0]);
	expect(request.tools ?? []).toEqual([]);
	expect(request.messages.map((m: { content: string }) => m.content)).toEqual(["System text", call.prompt]);
});
test("an otherwise valid empty response for another request is rejected", async () => {
	const { model, call } = input();
	parts = [
		{
			delta: {
				content: JSON.stringify({
					schemaVersion: 1,
					requestHash: "b".repeat(64),
					edits: [],
				}),
			},
			finish_reason: "stop",
		},
	];
	await expect(runSynthesis(model, "fixture", { ...call, claim: send => send() })).rejects.toThrow("invalid_output");
});
test.each(["tool", "invalid", "oversize"])("terminates %s response without interpreting it", async kind => {
	const { model, call } = input();
	parts =
		kind === "tool"
			? [
					{
						delta: {
							tool_calls: [
								{
									index: 0,
									id: "call",
									type: "function",
									function: { name: "write", arguments: "{}" },
								},
							],
						},
						finish_reason: "tool_calls",
					},
				]
			: [
					{
						delta: {
							content: kind === "invalid" ? "not JSON" : "x".repeat(33000),
						},
						finish_reason: "stop",
					},
				];
	await expect(runSynthesis(model, "fixture", { ...call, claim: send => send() })).rejects.toThrow("invalid_output");
	expect(bodies.length).toBe(1);
});
