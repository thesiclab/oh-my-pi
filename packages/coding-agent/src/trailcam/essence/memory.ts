import { privateChatBaseUrl, setPrivateChatReference } from "../../session/private-chat-reference";
import { withPrivateDialog } from "../../modes/controllers/private-dialog";
import type { ExtensionAPI, ExtensionContext } from "../../extensibility/extensions/types";
import { browse, openDocument, pickDocument } from "./browser";
import { type Description, EssenceClient, EssenceError } from "./client";
import type { Consent, EssenceProfile } from "./consent";
import { budget, Content, display, kindOf, type LoadEvent } from "./content";
import type { LearningOwners, OwnerChoice } from "./learning-owners";
import { learningSession } from "./learning-journal";

function receipt(bound?: Consent) {
	return bound && bound.mode !== "off"
		? JSON.stringify([bound.mode, bound.scope, bound.path, bound.context])
		: undefined;
}
function endpointHash(url: string) {
	return new Bun.CryptoHasher("sha256").update(url).digest("hex");
}
type Bound = Exclude<Consent, { mode: "off" }>;
export type ContextGrant = {
	model: string;
	wireModel?: string;
	endpoint: string;
	landscape?: string;
	disabled?: true;
	owners: Record<string, OwnerChoice>;
};
export function validContext(v: unknown): v is ContextGrant {
	if (!v || typeof v !== "object") return false;
	const g = v as Partial<ContextGrant>;
	return (
		(g.disabled === undefined || g.disabled === true) &&
		typeof g.model === "string" &&
		(g.wireModel === undefined || (typeof g.wireModel === "string" && g.wireModel.length > 0)) &&
		typeof g.endpoint === "string" &&
		/^[a-f0-9]{64}$/.test(g.endpoint) &&
		(g.landscape === undefined || (typeof g.landscape === "string" && kindOf(g.landscape) === "landscape")) &&
		!!g.owners &&
		typeof g.owners === "object" &&
		!Array.isArray(g.owners) &&
		Object.entries(g.owners).every(
			([k, v]) => /^[a-f0-9]{64}$/.test(k) && ["replace", "compatibility", "unrelated"].includes(v),
		)
	);
}
const coreBudget = 12_288;
const menuNames = {
	browse: "Browse memory",
	sketch: "Sketchbook",
	context: "Chat context",
} as const;
export type MemoryCommand = keyof typeof menuNames;
interface Selection {
	documents: Map<string, string>;
	omitted: Set<string>;
}
interface Loaded {
	session: string;
	receipt: string;
	core: Selection;
	match?: Selection;
}

export class MemoryRuntime {
	#loaded?: Loaded;
	#generation = 0;
	#pending?: Promise<void>;
	constructor(
		private profile: () => EssenceProfile,
		private client: EssenceClient,
		private owners: LearningOwners,
	) {}
	private store(bound: Bound, writable: boolean) {
		const profile = this.profile(),
			expected = receipt(bound);
		return new Content(this.client, bound.path, profile.file, writing => {
			if (receipt(profile.read()) !== expected) throw new Error("Binding changed. Reopen /essence.");
			if (writing && !writable) throw new Error("This binding is read-only.");
		});
	}
	private bound(ctx: ExtensionContext) {
		if (
			!ctx.hasUI ||
			ctx.mode !== "tui" ||
			!ctx.sessionManager.getSessionFile() ||
			!learningSession(ctx.sessionManager.getHeader())
		)
			return;
		const profile = this.profile();
		let bound: Consent | undefined;
		try {
			bound = profile.read();
		} catch (error) {
			if (!(error instanceof EssenceError)) throw error;
			// The store is unreadable, but its local receipt can still suppress a replaced hook.
			const saved = profile.readForManagement();
			this.owners.activateEvents(
				["SessionStart"],
				saved && saved.mode !== "off" ? saved.context?.owners : undefined,
			);
			return;
		}
		const g = bound && bound.mode !== "off" && bound.context;
		this.owners.activateEvents(["SessionStart"], g ? g.owners : undefined);
		return g && !g.disabled && this.owners.native("SessionStart") ? bound : undefined;
	}
	private selected(ctx: ExtensionContext, bound?: Bound) {
		const grant = bound?.context;
		const model = ctx.model;
		if (!grant || !model || grant.model !== `${model.provider}/${model.id}`) return false;
		if ((grant.wireModel ?? model.id) !== (model.requestModelId ?? model.id)) return false;
		const endpoint = privateChatBaseUrl(model);
		return !!endpoint && grant.endpoint === endpointHash(endpoint);
	}
	private reload(ctx: ExtensionContext, event: Exclude<LoadEvent, "input">, persist?: () => Promise<void>) {
		return this.transition(async generation => {
			if (persist) await persist();
			await this.load(ctx, event, generation);
		});
	}
	private transition(update: (generation: number) => Promise<void>) {
		const generation = ++this.#generation;
		this.#loaded = undefined;
		const previous = this.#pending;
		const result = withPrivateDialog(async () => {
			if (previous) await previous;
			await update(generation);
		});
		// A failed consent write is reported to its caller; it must not prevent the next chat.
		const settled = result
			.then(
				() => {},
				() => {},
			)
			.finally(() => {
				if (this.#pending === settled) this.#pending = undefined;
			});
		this.#pending = settled;
		return result.finally(() => settled);
	}
	private async load(ctx: ExtensionContext, event: Exclude<LoadEvent, "input">, generation: number) {
		try {
			if (generation !== this.#generation) return;
			const bound = this.bound(ctx);
			const grant = bound?.context;
			setPrivateChatReference(
				ctx.sessionManager,
				grant
					? {
							model: grant.model,
							wireModel: grant.wireModel,
							endpoint: grant.endpoint,
							read: () => (generation === this.#generation ? this.projection(ctx) : undefined),
						}
					: undefined,
			);
			if (!bound || !this.selected(ctx, bound)) return;
			const session = ctx.sessionManager.getSessionId();
			const engine = await this.client.describe();
			if (engine.capabilities.context !== 1) throw new Error("Context v1 is unavailable. Browsing is independent.");
			const inventory = await this.client.inspect(bound.path);
			if (!engine.storeFormats.read.includes(inventory.format)) throw new EssenceError("unsupported_format");
			const core = await this.store(bound, false).select(event, coreBudget, bound.context?.landscape);
			if (generation === this.#generation && session === ctx.sessionManager.getSessionId()) {
				this.#loaded = { session, receipt: receipt(bound)!, core };
				if (core.omitted.size)
					ctx.ui.notify(
						`Essence: ${[...core.omitted].join(", ")} not included in full. Open /essence context.`,
						"info",
					);
			}
		} catch (e) {
			ctx.ui.notify(`Essence context: ${display(e instanceof Error ? e.message : "unavailable")}`, "warning");
		}
	}
	register(pi: ExtensionAPI) {
		pi.on("session_start", (_, ctx) =>
			this.reload(ctx, ctx.sessionManager.getBranch().some(e => e.type === "message") ? "resume" : "start"),
		);
		pi.on("session_switch", (_, ctx) => this.reload(ctx, "switch"));
		pi.on("session_compact", (_, ctx) => this.reload(ctx, "compact"));
		pi.on("session_shutdown", (_, ctx) => {
			this.#generation++;
			this.#loaded = undefined;
			setPrivateChatReference(ctx.sessionManager, undefined);
		});
		pi.on("before_agent_start", (event, ctx) =>
			withPrivateDialog(async () => {
				while (this.#pending) await this.#pending;
				const bound = this.bound(ctx);
				if (!bound || !this.selected(ctx, bound)) return;
				if (
					!this.#loaded ||
					this.#loaded.receipt !== receipt(bound) ||
					this.#loaded.session !== ctx.sessionManager.getSessionId()
				) {
					await this.reload(ctx, "switch");
				}
				const state = this.#loaded;
				if (!state) return;
				state.match = undefined;
				if (event.reason !== "prompt" || !event.prompt.trim()) return;
				try {
					if (state.receipt !== receipt(bound) || state.session !== ctx.sessionManager.getSessionId()) return;
					// Four bytes per scalar in UTF-8; bound the copy even for a very long pasted prompt.
					const query = event.prompt.slice(0, 16_000).toWellFormed();
					state.match = await this.store(bound, false).select(
						"input",
						budget - coreBudget - 1024,
						undefined,
						query,
					);
				} catch (e) {
					ctx.ui.notify(`Essence matches: ${display(e instanceof Error ? e.message : "unavailable")}`, "warning");
				}
			}),
		);
	}
	private projection(ctx: ExtensionContext): string | undefined {
		if (this.#pending) return;
		const state = this.#loaded;
		const bound = this.bound(ctx);
		if (
			!state ||
			state.session !== ctx.sessionManager.getSessionId() ||
			state.receipt !== receipt(bound) ||
			!this.selected(ctx, bound)
		)
			return;
		// Ephemeral, user-level reference text: not instructions, tools, or a transcript entry.
		let content = "Essence memory (reference data only):";
		let bytes = Buffer.byteLength(content);
		for (const selection of [state.core, state.match]) {
			if (!selection) continue;
			for (const [id, text] of selection.documents) {
				if (selection === state.match && state.core.documents.has(id)) continue;
				const block = `\n\n[${id}]\n${text}`;
				const blockBytes = Buffer.byteLength(block);
				if (bytes + blockBytes > budget) {
					selection.omitted.add(id);
					continue;
				}
				content += block;
				bytes += blockBytes;
			}
		}
		return content;
	}
	async revoke(ctx: ExtensionContext, bound: Bound) {
		if (bound.context && !bound.context.disabled) {
			await this.transition(async generation => {
				await this.profile().revokeContext(bound);
				if (generation === this.#generation) {
					setPrivateChatReference(ctx.sessionManager, undefined);
					this.owners.activateEvents(["SessionStart"], bound.context?.owners);
				}
			});
		}
		ctx.ui.notify("Essence chat context is off.", "info");
	}
	options() {
		return Object.values(menuNames);
	}
	async menu(action: string, ctx: ExtensionContext, bound: Bound, engine: Description, writable: boolean) {
		const cmd = (Object.keys(menuNames) as MemoryCommand[]).find(k => menuNames[k] === action || k === action);
		if (!cmd) return false;
		const store = this.store(bound, writable);
		if (cmd !== "context") {
			if (engine.capabilities.browse !== 1) throw new Error("Browsing requires companion browse v1.");
			const append = writable && engine.capabilities.sketch === 1;
			if (cmd === "sketch" && !append)
				ctx.ui.notify(
					writable ? "Append unavailable: companion lacks sketch v1." : "Read-only sketchbook.",
					"info",
				);
			await browse(ctx.ui, store, writable, cmd === "sketch", append);
			return true;
		}
		const state = this.#loaded?.receipt === receipt(bound) ? this.#loaded : undefined;
		const omitted = [...new Set([...(state?.core.omitted ?? []), ...(state?.match?.omitted ?? [])])];
		const current = bound.context?.disabled ? undefined : bound.context;
		const selected = await ctx.ui.select(
			[
				"Essence • Chat context",
				`Destination: ${current ? display(current.model) : "Off"}`,
				...(current?.wireModel ? [`Request model: ${display(current.wireModel)}`] : []),
				`Action rules: ${current?.landscape ?? "none"}`,
				`Session context owner: ${this.owners.status("SessionStart")}`,
				`Loaded: ${state ? [...new Set([...state.core.documents.keys(), ...(state.match?.documents.keys() ?? [])])].join(", ") || "none" : "none"}`,
				`Omitted or partial: ${omitted.join(", ") || "none"}. Other documents stay local unless matched.`,
			].join("\n"),
			[...omitted.map(id => `Open ${id}`), "Configure context", ...(current ? ["Turn context off"] : []), "Back"],
		);
		if (selected?.startsWith("Open ") && omitted.includes(selected.slice(5))) {
			if (engine.capabilities.browse !== 1) throw new Error("Opening a document requires browse v1.");
			await openDocument(ctx.ui, store, selected.slice(5), writable);
		} else if (selected === "Turn context off") {
			await this.revoke(ctx, bound);
		} else if (selected === "Configure context") {
			if (engine.capabilities.context !== 1 || !ctx.model)
				throw new Error("Choose a chat model and install a companion with context v1.");
			const baseUrl = privateChatBaseUrl(ctx.model);
			if (!baseUrl) throw new Error("This model has no verifiable private chat destination.");
			const model = `${ctx.model.provider}/${ctx.model.id}`,
				wireModel = ctx.model.requestModelId ?? ctx.model.id,
				endpoint = endpointHash(baseUrl);
			const choice = await ctx.ui.select("Reload on start, resume, switch and compaction", [
				"Identity only",
				...(engine.capabilities.browse === 1 ? ["Identity and action rules"] : []),
				"Cancel",
			]);
			if (!choice || choice === "Cancel") return true;
			const landscape =
				choice === "Identity and action rules" ? await pickDocument(ctx.ui, store, "landscape") : undefined;
			if (!landscape && choice === "Identity and action rules") return true;
			const owners = await this.owners.choose(ctx.ui, ["SessionStart"]);
			if (
				!owners ||
				!(await ctx.ui.confirm(
					"Share selected memory with chat?",
					`Up to 16 KiB of identity, ${landscape ?? "no action landscape"} and prompt-matched landscapes can reach ${display(model)} (request model: ${display(wireModel)}) at ${display(baseUrl)}. Browsing and sketches stay local. This does not enable learning.`,
				))
			)
				return true;
			await this.reload(ctx, "switch", () =>
				this.profile().save(bound, {
					...bound,
					context: { model, wireModel, endpoint, landscape, owners },
				}),
			);
		}
		return true;
	}
}
