import { getPrivateChatReference, privateChatBaseUrl } from "../../src/session/private-chat-reference";
import { expect, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EssenceClient } from "../../src/trailcam/essence/client";
import { EssenceProfile } from "../../src/trailcam/essence/consent";
import { Content, budget } from "../../src/trailcam/essence/content";
import { LearningOwners } from "../../src/trailcam/essence/learning-owners";
import { MemoryRuntime } from "../../src/trailcam/essence/memory";
import type { ExtensionAPI, ExtensionContext } from "../../src/extensibility/extensions/types";

const model = {
	provider: "openai-codex",
	api: "openai-codex-responses",
	id: "chat",
	baseUrl: "http://127.0.0.1:1/v1",
};
test("context reload replaces the previous projection, never the transcript; revocation takes effect on the next provider request", async () => {
	const home = fs.realpathSync(fs.mkdtempSync(join(tmpdir(), "trailcam-memory-")));
	try {
		const profile = new EssenceProfile(home, "notes", join(home, "project"));
		const owners = new LearningOwners();
		const token = owners.declare("SessionStart", "trusted receipt", "trusted hook")!;
		const bound = {
			mode: "fresh",
			scope: "personal",
			learning: false,
			path: profile.freshPath,
			context: {
				model: "openai-codex/chat",
				endpoint: new Bun.CryptoHasher("sha256")
					.update(privateChatBaseUrl(model as NonNullable<ExtensionContext["model"]>)!)
					.digest("hex"),
				landscape: "landscape:rules",
				owners: { [token]: "replace" },
			},
		} as const;
		fs.mkdirSync(profile.freshPath, { recursive: true, mode: 0o700 });
		await profile.save(undefined, bound);
		let marker = "initial identity",
			id = "first",
			resumed = false;
		const events: unknown[] = [];
		const client = new EssenceClient(async req => {
			let result: unknown;
			if (req.op === "describe")
				result = {
					packageVersion: "3.8.0",
					protocol: { major: 1, minor: 0 },
					storeFormats: { read: [1], write: [1] },
					capabilities: { store: 1, context: 1 },
				};
			else if (req.op === "store.inspect")
				result = {
					kind: "native",
					format: 1,
					writable: true,
					migrationRequired: false,
					documents: { portrait: 1, landscapes: 3, months: 4 },
				};
			else if (req.op === "context.select") {
				events.push(req.args.event);
				result = {
					items:
						req.args.event === "input"
							? [
									{
										id: "landscape:fruit",
										text: "matched orchard",
										omitted: false,
									},
								]
							: [
									{ id: "portrait", text: marker, omitted: true },
									...(req.args.actionLandscape
										? [{ id: req.args.actionLandscape, text: "selected rule", omitted: false }]
										: []),
								],
					omittedIds: [],
				};
			} else throw Error("unexpected operation");
			return { v: 1, id: req.id, ok: true, result };
		});
		const listeners = new Map<string, Function>();
		const pi = {
			on: (name: string, f: Function) => listeners.set(name, f),
		} as unknown as ExtensionAPI;
		const ctx = {
			hasUI: true,
			mode: "tui",
			model,
			ui: { notify() {} },
			sessionManager: {
				getSessionFile: () => "persisted.jsonl",
				getSessionId: () => id,
				getHeader: () => ({}),
				getBranch: () => (resumed ? [{ type: "message" }] : []),
			},
		} as unknown as ExtensionContext;
		const memory = new MemoryRuntime(() => profile, client, owners);
		memory.register(pi);
		const fire = (key: string, args = {}) => listeners.get(key)!(args, ctx);
		const projection = () => getPrivateChatReference(ctx.sessionManager)?.read();
		const start = fire("session_start");
		const firstTurn = fire("before_agent_start", {
			reason: "prompt",
			prompt: "apple",
		});
		await firstTurn;
		await start;
		expect(await projection()).toContain("initial identity");
		expect(await projection()).toContain("matched orchard");
		const previousTurn = getPrivateChatReference(ctx.sessionManager)!;
		marker = "compacted identity";
		await fire("session_compact");
		expect(projection()).toContain(marker);
		expect(previousTurn.read()).toBeUndefined();
		expect(await projection()).not.toContain("matched orchard");
		id = "second";
		expect(await projection()).toBeUndefined();
		marker = "switched";
		await fire("session_switch");
		expect(projection()).toContain(marker);
		resumed = true;
		marker = "resumed";
		await fire("session_start");
		expect(projection()).toContain(marker);
		expect(events).toEqual(["start", "input", "compact", "switch", "resume"]);
		// Diagnostics, cache replay and compaction conversion do not opt into private chat.
		expect(listeners.get("context")?.({ messages: [] }, ctx)).toBeUndefined();
		ctx.model = { ...model, id: "other" } as typeof ctx.model;
		await fire("session_start");
		expect(owners.compatibility(token)).toBe(false);
		expect(await projection()).toBeUndefined();
		ctx.model = model as typeof ctx.model;
		marker = "returned to approved destination";
		await fire("before_agent_start", { reason: "prompt", prompt: "apple" });
		expect(projection()).toContain(marker);
		// A legacy receipt only approved the catalog ID, not a new alias hidden behind it.
		ctx.model = { ...model, requestModelId: "aliased-target" } as typeof ctx.model;
		expect(projection()).toBeUndefined();
		const answers = ["Configure context", "Identity only", "Essence hook: replace with native"];
		let confirmation = "";
		Object.assign(ctx.ui, {
			select: async () => answers.shift(),
			confirm: async (_title: string, detail: string) => {
				confirmation = detail;
				return true;
			},
		});
		await memory.menu("context", ctx, bound, await client.describe(), false);
		expect(confirmation).toContain("request model: aliased-target");
		expect(projection()).toContain(marker);
		const receipt = profile.read();
		if (!receipt || receipt.mode === "off") throw Error("missing approval");
		expect(receipt.context?.wireModel).toBe("aliased-target");
		expect(getPrivateChatReference(ctx.sessionManager)?.wireModel).toBe("aliased-target");
		ctx.model = { ...model, requestModelId: "another-target" } as typeof ctx.model;
		expect(projection()).toBeUndefined();
		await memory.revoke(ctx, receipt);
		expect(projection()).toBeUndefined();
		expect(owners.compatibility(token)).toBe(false);
		expect(profile.read()).toMatchObject({
			mode: "fresh",
			context: { disabled: true },
		});
	} finally {
		fs.rmSync(home, { recursive: true, force: true });
	}
});

test("rejects a companion that exceeds the host budget in multibyte text or projects a sketch to chat", async () => {
	for (const item of [
		{ id: "portrait", text: "雪".repeat(budget / 2), omitted: false },
		{ id: "month:2024-02", text: "not chat data", omitted: false },
	]) {
		const local = new Content(
			new EssenceClient(async req => ({
				v: 1,
				id: req.id,
				ok: true,
				result: { items: [item], omittedIds: [] },
			})),
			"/unused",
			"/unused/consent",
			() => {},
		);
		await expect(local.select("resume", budget)).rejects.toThrow(expect.objectContaining({ code: "transport" }));
	}
});
