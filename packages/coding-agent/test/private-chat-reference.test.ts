import { expect, it, spyOn } from "bun:test";
import * as fs from "node:fs/promises";
import { completeSimple } from "@oh-my-pi/pi-ai";
import { getBundledModel } from "@oh-my-pi/pi-catalog/models";
import { Settings } from "../src/config/settings";
import { privateChatBaseUrl, setPrivateChatReference } from "../src/session/private-chat-reference";
import { textEvents } from "../../ai/test/helpers/tai10-anthropic";
import {
	createCompletedCodexSse,
	createCodexTestToken,
	createSseTestModel,
	sseResponse,
} from "../../ai/test/helpers/tai5";
import { LeanSessionKit } from "./helpers/sdk-lean-session";

it.each(["anthropic", "openai-codex"] as const)(
	"keeps %s references on approved gateway chat requests",
	async provider => {
		const bodies: string[] = [];
		const anthropic = provider === "anthropic";
		const response = anthropic
			? textEvents("ok")
					.map(e => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`)
					.join("")
			: createCompletedCodexSse("ok");
		using server = Bun.serve({
			hostname: "127.0.0.1",
			port: 0,
			async fetch(request) {
				bodies.push(await request.text());
				return sseResponse(response);
			},
		});
		const model = {
			...(anthropic ? getBundledModel("anthropic", "claude-sonnet-4-5") : createSseTestModel(server.url.origin)),
			baseUrl: server.url.origin,
			preferWebsockets: false,
		};
		await using kit = new LeanSessionKit("private-chat-", { keys: [provider] });
		const apiKey = anthropic ? "test-key" : createCodexTestToken();
		const session = await kit.start({
			model,
			getApiKey: async () => apiKey,
			settings: Settings.isolated({
				"retry.enabled": false,
				"compaction.keepRecentTokens": 1,
			}),
			cacheWarming: "off",
		});
		const sentinel = "private-reference-not-for-maintenance";
		setPrivateChatReference(session.sessionManager, {
			model: `${provider}/${model.id}`,
			endpoint: new Bun.CryptoHasher("sha256").update(privateChatBaseUrl(model)!).digest("hex"),
			read: () => sentinel,
		});
		const warming = spyOn(session, "startCacheWarming");
		const notices = spyOn(session, "emitNotice");
		try {
			await session.prompt("hello");
			expect(bodies.find(body => body.includes(sentinel))).toBeDefined();
			const dump = await session.dumpLlmRequestToTmpDir();
			try {
				expect(await Bun.file(dump!).text()).not.toContain(sentinel);
			} finally {
				await fs.rm(dump!);
			}
			const [warmModel, context, options] = warming.mock.calls.at(-1)!;
			bodies.length = 0;
			await completeSimple(warmModel, context, {
				...options,
				apiKey,
				preferWebsockets: false,
				maxTokens: 1,
			});
			expect(bodies.length).toBeGreaterThan(0);
			expect(bodies.join("")).not.toContain(sentinel);
			if (anthropic) {
				await session.prompt("second turn before compaction");
				bodies.length = 0;
				await session.compact(undefined, { mode: "soft" });
				expect(bodies.length).toBeGreaterThan(0);
				expect(bodies.join("")).not.toContain(sentinel);
			}
			session.agent.setModel({ ...model, id: "fallback-chat" });
			bodies.length = 0;
			await session.prompt("continue");
			expect(session.messages.at(-1)).toMatchObject({
				role: "assistant",
				stopReason: "stop",
			});
			expect(bodies.join("")).not.toContain(sentinel);
			expect(notices.mock.calls.some(([, message]) => message.startsWith("Private memory omitted:"))).toBe(true);
		} finally {
			warming.mockRestore();
			notices.mockRestore();
		}
	},
);
