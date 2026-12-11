import { withPrivateDialog } from "../../modes/controllers/private-dialog";
import * as fs from "node:fs";
import * as path from "node:path";
import { getActiveProfile } from "@oh-my-pi/pi-utils/dirs";
import type { ExtensionContext, ExtensionFactory, ExtensionUIContext } from "../../extensibility/extensions/types";
import { launchHome } from "../trust-store";
import { type Description, EssenceClient, EssenceError, type Inventory } from "./client";
import { LearningRuntime } from "./learning";
import { MemoryRuntime } from "./memory";
import { LearningOwners } from "./learning-owners";
import { checkStatus, NativeChecks, onNewCheckInput } from "./checks";
import { recoverOwnedChange, reviewChanges } from "./review";
import { learningSession } from "./learning-journal";
import { type Consent, EssenceProfile, storeIdentity } from "./consent";

type SetupUI = Pick<ExtensionUIContext, "select" | "input" | "confirm">;

/** Keep live getters and handler signals; never mirror profile consent or store contents to guests. */
function hostEssenceContext(ctx: ExtensionContext): ExtensionContext {
	const ui = ctx.ui;
	const dialogs = {
		select: (title, choices, opts) => ui.select(title, choices, { ...opts, hostOnly: true }),
		confirm: (title, message, opts) => ui.confirm(title, message, { ...opts, hostOnly: true }),
		input: (title, placeholder, opts) => ui.input(title, placeholder, { ...opts, hostOnly: true }),
		editor: (title, text, opts, editor) => ui.editor(title, text, { ...opts, hostOnly: true }, editor),
	} satisfies Pick<ExtensionUIContext, "select" | "confirm" | "input" | "editor">;
	return Object.create(ctx, {
		ui: { value: Object.setPrototypeOf(dialogs, ui) },
	});
}
const fresh = "Start fresh";
const existing = "Use an existing store";
const off = "Off";
const cancel = "Cancel";
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "?");
function details(profile: EssenceProfile, store: string, scope: string, chat: string, learning?: string) {
	return [
		`Profile: ${clean(profile.name)} · Scope: ${scope}`,
		`Store: ${clean(store)}`,
		"Stored locally: portrait, landscapes and monthly sketches.",
		`Chat: ${clean(chat)}. Browsing stays local. Enable selected memory separately in Chat context.`,
		learning ?? "Learning: off. Synthesis provider/model: none.",
	];
}
function inventory(store: Inventory) {
	const d = store.documents;
	return `${store.kind}, format ${store.format}: ${d.portrait} portrait, ${d.landscapes} landscapes, ${d.months} monthly sketches.`;
}
function compatible(store: Inventory, engine: Description) {
	if (!engine.storeFormats.read.includes(store.format)) throw new EssenceError("unsupported_format");
}
export async function chooseEssence(
	ui: SetupUI,
	client: EssenceClient,
	engine: Description,
	profile: EssenceProfile,
	previous: Consent | undefined,
	chat: string,
) {
	const choice = await ui.select(
		[
			"Essence • Choose a store",
			...details(profile, profile.freshPath, "personal or work (choose next)", chat),
			"Off disconnects this profile without deleting files.",
		].join("\n"),
		[fresh, existing, off, cancel],
	);
	if (!choice || choice === cancel) return;
	if (choice === off) {
		await profile.save(previous, { mode: "off" });
		return;
	}
	if (choice !== fresh && choice !== existing) return;
	const scope = await ui.select("Which scope is this binding for?", ["personal", "work", cancel]);
	if (scope !== "work" && scope !== "personal") return;
	if (choice === fresh) {
		if (!engine.storeFormats.write.includes(1)) throw new EssenceError("unsupported_format");
		if (
			!(await ui.confirm("Create a new profile store?", details(profile, profile.freshPath, scope, chat).join("\n")))
		)
			return;
		await profile.save(previous, { mode: "fresh", path: profile.freshPath, scope, learning: false }, async () => {
			if (fs.lstatSync(profile.freshPath, { throwIfNoEntry: false }))
				throw new Error("That store already exists. Choose Use an existing store; no files were replaced.");
			await client.create(profile.freshPath, scope);
		});
		return;
	}
	const selected = await ui.input("Absolute path of the existing Essence store (inspect only)");
	if (!selected) return;
	if (!path.isAbsolute(selected)) throw new Error("Enter an absolute store path.");
	const store = path.resolve(selected);
	const approvedIdentity = storeIdentity(store);
	const stop = new AbortController();
	const snapshot = await Promise.race([
		client.inspect(store, stop.signal),
		ui
			.select("Inspecting existing store (read-only)…", [cancel], {
				signal: stop.signal,
			})
			.then(() => undefined),
	]).finally(() => stop.abort());
	if (!snapshot) return;
	if (storeIdentity(store) !== approvedIdentity) throw new EssenceError("conflict");
	compatible(snapshot, engine);
	const summary = [
		...details(profile, store, scope, chat),
		inventory(snapshot),
		snapshot.migrationRequired
			? "Migration would be needed to write. No migration will run."
			: "No migration is needed.",
		"Shared contents: other profiles or programs can change these files. Bind read-only?",
	].join("\n");
	if (!(await ui.confirm("Use this existing store read-only?", summary))) return;
	await profile.save(
		previous,
		{ mode: "read-only", path: store, scope, learning: false },
		async () => {
			const current = await client.inspect(store);
			compatible(current, engine);
			if (
				storeIdentity(store) !== approvedIdentity ||
				current.kind !== snapshot.kind ||
				current.format !== snapshot.format ||
				current.writable !== snapshot.writable ||
				current.migrationRequired !== snapshot.migrationRequired ||
				current.documents.portrait !== snapshot.documents.portrait ||
				current.documents.landscapes !== snapshot.documents.landscapes ||
				current.documents.months !== snapshot.documents.months
			)
				throw new EssenceError("conflict");
		},
		approvedIdentity,
	);
}

export function nativeEssenceExtension(
	cwd: string,
	interactive: boolean,
	persistent: boolean,
	client = new EssenceClient(),
	owners = new LearningOwners(),
): ExtensionFactory {
	return pi => {
		let runtime: LearningRuntime | undefined;
		let checks: NativeChecks | undefined;
		let lifecycle = 0;
		const memory = new MemoryRuntime(() => new EssenceProfile(launchHome, getActiveProfile(), cwd), client, owners);
		if (interactive && persistent) memory.register(pi);
		async function run(ctx: ExtensionContext, startup: boolean, command: string) {
			const activation = lifecycle;
			if (!interactive || !ctx.hasUI || ctx.mode !== "tui") return;
			ctx = hostEssenceContext(ctx);
			if (!persistent || !ctx.sessionManager.getSessionFile()) {
				if (!startup) ctx.ui.notify("Essence: no session persistence. No store is read or bound.", "info");
				return;
			}
			if (!learningSession(ctx.sessionManager.getHeader())) return;
			try {
				const profile = new EssenceProfile(launchHome, getActiveProfile(), cwd);
				const saved = startup ? profile.read() : profile.readForManagement();
				if (!startup && command === "context off") {
					if (saved && saved.mode !== "off") await memory.revoke(ctx, saved);
					else ctx.ui.notify("Essence chat context is off.", "info");
					return;
				}
				const learning = (runtime ??= new LearningRuntime(profile, client, owners));
				const rules = (checks ??= new NativeChecks(profile, client, owners));
				if (startup && saved?.mode === "off") return;
				const chat = ctx.model ? `${ctx.model.provider}/${ctx.model.id}` : "no model selected";
				if (
					!startup &&
					saved?.mode === "off" &&
					(await ctx.ui.select(
						`Essence: Off for ${clean(profile.name)}. Files are intact; no provider receives Essence data.`,
						["Set up", cancel],
					)) !== "Set up"
				)
					return;
				let engine: Description;
				try {
					engine = await client.describe();
				} catch (e) {
					rules.activate();
					if (startup || !saved || saved.mode === "off") throw e;
					if (command === "context" && saved.context && !saved.context.disabled) {
						if (
							await ctx.ui.confirm(
								"Turn chat context off?",
								"The companion is unavailable. Your store binding and files will stay intact.",
							)
						)
							await memory.revoke(ctx, saved);
						return;
					}
					const reason = clean(e instanceof Error ? e.message : "Engine unavailable.");
					if (
						await ctx.ui.confirm(
							"Disconnect this unavailable store?",
							[
								...details(profile, saved.path, saved.scope, chat),
								reason,
								"Disconnecting removes only this profile’s binding.",
							].join("\n"),
						)
					) {
						await profile.save(saved, { mode: "off" });
						learning.stop();
					}
					return;
				}
				if (!startup || (saved && saved.mode !== "off")) {
					const bound = saved && saved.mode !== "off" ? saved : undefined;
					let status = bound ? bound.mode : "not configured";
					let readable = false,
						writable = false;
					let inspecting = false,
						recoveryConflict = false;
					const inspectBinding = async () => {
						if (!bound || JSON.stringify(profile.read()) !== JSON.stringify(bound))
							throw new EssenceError("conflict");
						inspecting = true;
						const info = await client.inspect(bound.path);
						inspecting = false;
						compatible(info, engine);
						readable = true;
						writable =
							bound.mode === "fresh" &&
							info.kind === "native" &&
							info.writable &&
							!info.migrationRequired &&
							engine.storeFormats.write.includes(info.format);
						return info;
					};
					if (bound) {
						try {
							status += ` · ${inventory(await inspectBinding())}`;
						} catch (e) {
							if (startup) throw e;
							recoveryConflict = inspecting && e instanceof EssenceError && e.code === "conflict";
							status += ` (unavailable: ${clean(e instanceof Error ? e.message : "inspect failed")})`;
						}
					}
					if (!readable && bound?.context && !bound.context.disabled && command === "context") {
						if (
							await ctx.ui.confirm(
								"Turn chat context off?",
								"The store is unavailable. Your binding and files will stay intact.",
							)
						)
							await memory.revoke(ctx, bound);
						return;
					}
					if (activation !== lifecycle) return;
					rules.activate(writable ? bound : undefined, engine);
					if (startup) {
						await learning.start(ctx, saved, engine);
						return;
					}
					const options = bound
						? [
								...(writable ? ["Learning"] : []),
								...(readable ? memory.options() : []),
								"Changes",
								"Checks",
								"Change store",
								"Disconnect",
								cancel,
							]
						: ["Set up", cancel];
					const action =
						command ||
						(await ctx.ui.select(
							[
								`Essence: ${status}`,
								...details(
									profile,
									bound?.path ?? profile.freshPath,
									bound?.scope ?? "not selected",
									chat,
									bound?.learning
										? `Learning: ${bound.learning.policy} · ${clean(bound.learning.provider)}/${clean(bound.learning.id)}`
										: undefined,
								),
								`Engine ${engine.packageVersion} · protocol 1.${engine.protocol.minor} · PreCompact: ${owners.status("PreCompact")} · SessionEnd: ${owners.status("SessionEnd")}`,
								...(bound ? [checkStatus(bound)] : []),
							].join("\n"),
							options,
						));
					if (activation !== lifecycle) return;
					if (bound && (action === "Changes" || action === "Checks")) {
						if (
							action === "Changes" &&
							recoveryConflict &&
							(await recoverOwnedChange(ctx.ui, profile, bound, client, engine, () => activation === lifecycle))
						) {
							await inspectBinding();
							if (activation !== lifecycle) return;
						}
						if (!readable || (bound.mode === "fresh" && !writable))
							return ctx.ui.notify(
								"Essence store is unavailable. Inspect the binding before continuing.",
								"warning",
							);
						if (action === "Checks") return await rules.menu(ctx.ui, bound, engine);
						return await reviewChanges(ctx.ui, profile, bound, client, engine, () => learning.retry(ctx, bound));
					}
					if (action === "Learning" && writable && bound?.mode === "fresh") {
						await learning.menu(ctx, bound, engine);
						return;
					}
					if (action && bound && readable && (await memory.menu(action, ctx, bound, engine, writable))) return;
					if (command)
						throw new Error(
							bound && readable
								? "Use /essence browse, sketch or context."
								: "Set up or reconnect a compatible store with /essence.",
						);
					if (action === "Disconnect") {
						await profile.save(saved, { mode: "off" });
						learning.stop();
						rules.activate();
						return;
					}
					if (action !== "Change store" && action !== "Set up") return;
				}
				await chooseEssence(ctx.ui, client, engine, profile, saved, chat);
				const changed = profile.read();
				if (activation === lifecycle) rules.activate(changed, engine);
				if (changed?.mode !== "fresh" || !changed.learning) learning.stop();
				if (changed && changed.mode !== "off" && JSON.stringify(changed) !== JSON.stringify(saved))
					ctx.ui.notify("Essence connected. Open /essence browse to read memory locally.", "info");
			} catch (error) {
				ctx.ui.notify(`Essence: ${clean(error instanceof Error ? error.message : "Unavailable.")}`, "warning");
			}
		}
		// A person may spend longer than the session_start hook deadline reading
		// consent. The UI owns the dialog, not the startup event's lifetime.
		let dialog: Promise<void> | undefined;
		function open(ctx: ExtensionContext, startup: boolean, command = "") {
			if (startup && dialog) return dialog;
			const epoch = lifecycle;
			const invoke = () => withPrivateDialog(() => run(ctx, startup, command));
			const next = dialog
				? dialog.then(() => {
						if (epoch === lifecycle) return invoke();
					})
				: invoke();
			const current = next.finally(() => {
				if (dialog === current) dialog = undefined;
			});
			dialog = current;
			return current;
		}
		pi.on("session_start", (_event, ctx) => {
			void open(ctx, true);
		});
		pi.on("auto_compaction_start", (_event, ctx) => {
			runtime?.capture(ctx, "PreCompact");
		});
		pi.on("session_compact", (_event, ctx) => {
			runtime?.compacted(ctx);
		});
		pi.on("agent_end", event => {
			runtime?.schedule();
			if (!event.willContinue) return checks?.finish("failed");
		});
		onNewCheckInput(pi, () => checks);
		pi.on("session_stop", async (event, ctx) => {
			runtime?.schedule();
			if (!interactive || !persistent || !ctx.hasUI || ctx.mode !== "tui" || !ctx.sessionManager.getSessionFile())
				return;
			try {
				return await checks?.settle(event, ctx.ui);
			} catch (error) {
				ctx.ui.notify(
					`Essence check skipped: ${clean(error instanceof Error ? error.message : "Unavailable.")}`,
					"warning",
				);
			}
		});
		pi.on("session_shutdown", async (_event, ctx) => {
			lifecycle++;
			runtime?.capture(ctx, "SessionEnd");
			runtime?.stop(true);
			checks?.activate();
			await checks?.interrupt();
		});
		pi.on("session_tree", (_event, ctx) => {
			runtime?.branchChanged(ctx);
		});
		pi.on("session_before_switch", (_event, ctx) => {
			runtime?.capture(ctx, "SessionEnd");
		});
		pi.on("session_switch", async (_event, ctx) => {
			lifecycle++;
			dialog = undefined;
			runtime?.stop();
			checks?.activate();
			await checks?.interrupt();
			void open(ctx, true);
		});
		pi.registerCommand("essence", {
			description: "Essence settings, browse, sketch or context",
			handler: (args, ctx) => open(ctx, false, args.trim()),
		});
	};
}
