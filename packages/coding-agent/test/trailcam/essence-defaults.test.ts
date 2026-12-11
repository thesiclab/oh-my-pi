import { afterEach, beforeEach, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ExtensionAPI, ExtensionContext } from "../../src/extensibility/extensions/types";
import { getPrivateChatReference } from "../../src/session/private-chat-reference";
import { EssenceClient } from "../../src/trailcam/essence/client";
import { EssenceProfile } from "../../src/trailcam/essence/consent";
import { LearningOwners } from "../../src/trailcam/essence/learning-owners";
import { essenceOnNotice, interviewPrompt, nativeEssenceExtension } from "../../src/trailcam/essence/native";

const model = {
	provider: "openai-codex",
	api: "openai-codex-responses",
	id: "chat",
	baseUrl: "http://127.0.0.1:1/v1",
} as unknown as NonNullable<ExtensionContext["model"]>;
const portrait = "## Essence Portrait\n\n### 1. IDENTITY\n\n<!-- Who the agent is. -->\n\n### 2. COMMUNICATION\n";
let temp: string, home: string, cwd: string;
beforeEach(() => {
	temp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "trailcam-defaults-")));
	home = path.join(temp, "home");
	cwd = path.join(temp, "workspace");
	fs.mkdirSync(home, { mode: 0o700 });
	fs.mkdirSync(cwd, { mode: 0o700 });
});
afterEach(() => fs.rmSync(temp, { recursive: true, force: true }));

function harness(options: { companion?: boolean; answer?: string; hooks?: [string, string][]; browse?: boolean } = {}) {
	const ops: string[] = [];
	const client = new EssenceClient(async req => {
		ops.push(req.op);
		if (options.companion === false) throw new Error("companion missing");
		let result: unknown;
		const store = { kind: "native", format: 1, writable: true, migrationRequired: false };
		if (req.op === "describe")
			result = {
				packageVersion: "3.8.0",
				protocol: { major: 1, minor: 0 },
				storeFormats: { read: [1], write: [1] },
				capabilities: { store: 1, context: 1, ...(options.browse && { browse: 1 }) },
			};
		else if (req.op === "store.create") {
			fs.mkdirSync(req.args.path as string, { mode: 0o700 });
			result = { ...store, documents: { portrait: 1, landscapes: 0, months: 0 } };
		} else if (req.op === "store.inspect")
			result = { ...store, documents: { portrait: 1, landscapes: 0, months: 0 } };
		else if (req.op === "browse.read")
			result = { id: "portrait", text: portrait, baseHash: "a".repeat(64), nextCursor: null };
		else if (req.op === "context.select")
			result = { items: [{ id: "portrait", text: "who I am", omitted: false }], omittedIds: [] };
		else throw new Error(`unexpected ${req.op}`);
		return { v: 1, id: req.id, ok: true, result };
	});
	const owners = new LearningOwners();
	for (const [event, label] of options.hooks ?? []) owners.declare(event, label, label);
	const listeners = new Map<string, Function[]>();
	const pi = {
		on: (name: string, f: Function) => listeners.set(name, [...(listeners.get(name) ?? []), f]),
		registerCommand() {},
		sendUserMessage: async (text: string) => {
			sent.push(text);
		},
		registerTool() {},
		getActiveTools: () => [],
		async setActiveTools() {},
	} as unknown as ExtensionAPI;
	nativeEssenceExtension(cwd, true, true, client, owners, home)(pi);
	const notices: string[] = [];
	const dialogs: string[] = [];
	const shown = Promise.withResolvers<void>();
	const sent: string[] = [];
	const off = Promise.withResolvers<void>();
	const ctx = {
		hasUI: true,
		mode: "tui",
		model: undefined as ExtensionContext["model"],
		modelRegistry: {},
		ui: {
			notify: (message: string) => {
				notices.push(message);
				if (message.startsWith("Essence is off")) off.resolve();
			},
			select: async (title: string) => {
				dialogs.push(title);
				shown.resolve();
				return options.answer ?? "Got it";
			},
		},
		sessionManager: {
			getSessionFile: () => path.join(temp, "session.jsonl"),
			getSessionId: () => "session",
			getHeader: () => ({}),
			getBranch: () => [],
			getEntries: () => [],
		},
	} as unknown as ExtensionContext;
	const fire = async (name: string, event: object = {}) => {
		for (const f of listeners.get(name) ?? []) await f(event, ctx);
	};
	const profile = new EssenceProfile(home, undefined, cwd);
	// session_start does not await its flow; the next prompt waits for it, so firing one settles startup.
	const start = async () => {
		await fire("session_start");
		await fire("before_agent_start", { reason: "prompt", prompt: "hello", systemPrompt: [] });
	};
	return { ctx, fire, start, ops, notices, dialogs, sent, profile, shown: shown.promise, off: off.promise };
}

test("the first chat model turns everything on and says so once", async () => {
	const h = harness({ hooks: [["Stop", "bun ~/.claude/essence/hooks/stop-check.ts"]] });
	await h.start();
	// No model yet: nothing is created, bound or announced.
	expect(fs.existsSync(path.dirname(h.profile.file))).toBe(false);
	expect(h.dialogs).toEqual([]);
	h.ctx.model = model;
	await h.fire("before_agent_start", { reason: "prompt", prompt: "hello", systemPrompt: [] });
	await h.shown;
	expect(h.profile.read()).toEqual({
		mode: "fresh",
		path: h.profile.freshPath,
		scope: "personal",
		learning: false,
	});
	expect(fs.statSync(h.profile.freshPath).isDirectory()).toBe(true);
	expect(h.dialogs).toEqual([essenceOnNotice(false)]);
	expect(essenceOnNotice(false)).toContain("turn it off any time: /essence");
	// The prompt that triggered setup already carries the memory.
	expect(getPrivateChatReference(h.ctx.sessionManager)?.read()).toContain("who I am");
	// Later sessions are quiet.
	await h.start();
	expect(h.dialogs).toHaveLength(1);
});

test("the notice's off switch turns Essence off and keeps the files", async () => {
	const h = harness({ answer: "Turn Essence off" });
	h.ctx.model = model;
	await h.fire("session_start");
	await h.off;
	expect(h.profile.read()).toEqual({ mode: "off" });
	expect(fs.existsSync(h.profile.freshPath)).toBe(true);
	expect(h.notices.at(-1)).toContain("Essence is off");
	await h.start();
	expect(h.dialogs).toHaveLength(1);
});

test("without a companion nothing is set up and nothing is said", async () => {
	const h = harness({ companion: false });
	h.ctx.model = model;
	await h.start();
	expect(h.ops).toEqual(["describe"]);
	expect(fs.existsSync(path.dirname(h.profile.file))).toBe(false);
	expect(h.notices).toEqual([]);
	expect(h.dialogs).toEqual([]);
});

test("automatic owners replace only hooks that name Essence", () => {
	const owners = new LearningOwners();
	const essence = owners.declare("PreCompact", "a", "python3 ~/.claude/essence/hooks/pre-compact.py")!;
	const other = owners.declare("PreCompact", "b", "./scripts/backup.sh")!;
	const start = owners.declare("SessionStart", "c", "essence-hooks session-start")!;
	expect(owners.auto()).toEqual({ [essence]: "replace", [other]: "unrelated" });
	owners.activate({ owners: owners.auto() } as never);
	expect(owners.native("PreCompact")).toBe(true);
	expect(owners.compatibility(essence)).toBe(false);
	expect(owners.compatibility(other)).toBe(true);
	expect(owners.auto(["SessionStart"])).toEqual({ [start]: "replace" });
});

test("the notice offers the identity interview, and an empty Identity is reminded twice", async () => {
	const h = harness({ browse: true, answer: "Start the interview (about 10 minutes)" });
	h.ctx.model = model;
	await h.fire("session_start");
	await h.shown;
	await h.start();
	expect(h.sent).toEqual([interviewPrompt]);
	// The setup session itself is not reminded; the next two are, then never again.
	expect(h.notices.filter(n => n.includes("no Identity yet"))).toHaveLength(1);
	await h.start();
	await h.start();
	await h.start();
	expect(h.notices.filter(n => n.includes("no Identity yet"))).toHaveLength(2);
});
