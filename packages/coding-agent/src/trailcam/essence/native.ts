import * as fs from "node:fs";
import * as path from "node:path";
import { getActiveProfile } from "@oh-my-pi/pi-utils/dirs";
import type {
  ExtensionContext,
  ExtensionFactory,
  ExtensionUIContext,
} from "../../extensibility/extensions/types";
import { launchHome } from "../trust-store";
import {
  type Description,
  EssenceClient,
  EssenceError,
  type Inventory,
} from "./client";
import { type Consent, EssenceProfile } from "./consent";
import { LearningRuntime } from "./learning";
import { LearningOwners } from "./learning-owners";

type SetupUI = Pick<ExtensionUIContext, "select" | "input" | "confirm">;
const fresh = "Start fresh";
const existing = "Use an existing store";
const off = "Off";
const cancel = "Cancel";
const clean = (text: string) => text.replace(/[\p{Cc}\p{Cf}]/gu, "?");
function details(
  profile: EssenceProfile,
  store: string,
  scope: string,
  chat: string,
  learning?: string,
) {
  return [
    `Profile: ${clean(profile.name)} · Scope: ${scope}`,
    `Store: ${clean(store)}`,
    "Stored locally: portrait, landscapes and monthly sketches.",
    `Chat: ${clean(chat)}. No Essence context is sent by this version.`,
    learning ?? "Learning: off. Synthesis provider/model: none.",
  ];
}
function inventory(store: Inventory) {
  const d = store.documents;
  return `${store.kind}, format ${store.format}: ${d.portrait} portrait, ${d.landscapes} landscapes, ${d.months} monthly sketches.`;
}
function compatible(store: Inventory, engine: Description) {
  if (!engine.storeFormats.read.includes(store.format))
    throw new EssenceError("unsupported_format");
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
      ...details(
        profile,
        profile.freshPath,
        "personal or work (choose next)",
        chat,
      ),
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
  const scope = await ui.select("Which scope is this binding for?", [
    "personal",
    "work",
    cancel,
  ]);
  if (scope !== "work" && scope !== "personal") return;
  if (choice === fresh) {
    if (!engine.storeFormats.write.includes(1))
      throw new EssenceError("unsupported_format");
    if (
      !(await ui.confirm(
        "Create a new profile store?",
        details(profile, profile.freshPath, scope, chat).join("\n"),
      ))
    )
      return;
    await profile.save(
      previous,
      { mode: "fresh", path: profile.freshPath, scope, learning: false },
      async () => {
        if (fs.lstatSync(profile.freshPath, { throwIfNoEntry: false }))
          throw new Error(
            "That store already exists. Choose Use an existing store; no files were replaced.",
          );
        await client.create(profile.freshPath, scope);
      },
    );
    return;
  }
  const selected = await ui.input(
    "Absolute path of the existing Essence store (inspect only)",
  );
  if (!selected) return;
  if (!path.isAbsolute(selected))
    throw new Error("Enter an absolute store path.");
  const store = path.resolve(selected);
  if (fs.realpathSync.native(store) !== store)
    throw new EssenceError("unsafe_store");
  const snapshot = await client.inspect(store);
  compatible(snapshot, engine);
  const summary = [
    ...details(profile, store, scope, chat),
    inventory(snapshot),
    snapshot.migrationRequired
      ? "Migration would be needed to write. No migration will run."
      : "No migration is needed.",
    "Shared contents: other profiles or programs can change these files. Bind read-only?",
  ].join("\n");
  if (!(await ui.confirm("Use this existing store read-only?", summary)))
    return;
  await profile.save(
    previous,
    { mode: "read-only", path: store, scope, learning: false },
    async () => {
      const current = await client.inspect(store);
      compatible(current, engine);
      if (current.kind !== snapshot.kind || current.format !== snapshot.format)
        throw new EssenceError("conflict");
    },
  );
}

export function nativeEssenceExtension(
  cwd: string,
  interactive: boolean,
  persistent: boolean,
  client = new EssenceClient(),
  owners = new LearningOwners(),
): ExtensionFactory {
  return (pi) => {
    let runtime: LearningRuntime | undefined;
    let lifecycle = 0;
    async function run(ctx: ExtensionContext, startup: boolean) {
      const activation = lifecycle;
      if (!interactive || !ctx.hasUI || ctx.mode !== "tui") return;
      if (!persistent || !ctx.sessionManager.getSessionFile()) {
        if (!startup)
          ctx.ui.notify(
            "Essence: no session persistence. No store is read or bound.",
            "info",
          );
        return;
      }
      try {
        const profile = new EssenceProfile(launchHome, getActiveProfile(), cwd);
        const saved = profile.read();
        const learning = (runtime ??= new LearningRuntime(
          profile,
          client,
          owners,
        ));
        if (startup && saved?.mode === "off") return;
        const chat = ctx.model
          ? `${ctx.model.provider}/${ctx.model.id}`
          : "no model selected";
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
          if (startup || !saved || saved.mode === "off") throw e;
          const reason = clean(
            e instanceof Error ? e.message : "Engine unavailable.",
          );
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
          if (bound) {
            try {
              const info = await client.inspect(bound.path);
              compatible(info, engine);
              status += ` · ${inventory(info)}`;
            } catch (e) {
              if (startup) throw e;
              status += ` (unavailable: ${clean(e instanceof Error ? e.message : "inspect failed")})`;
            }
          }
          if (activation !== lifecycle) return;
          if (startup) {
            await learning.start(ctx, saved, engine);
            return;
          }
          const options = bound
            ? [
                ...(bound.mode === "fresh" ? ["Learning"] : []),
                "Change store",
                "Disconnect",
                cancel,
              ]
            : ["Set up", cancel];
          const action = await ctx.ui.select(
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
            ].join("\n"),
            options,
          );
          if (activation !== lifecycle) return;
          if (action === "Learning" && bound) {
            await learning.menu(ctx, bound, engine);
            return;
          }
          if (action === "Disconnect") {
            await profile.save(saved, { mode: "off" });
            learning.stop();
            return;
          }
          if (action !== "Change store" && action !== "Set up") return;
        }
        await chooseEssence(ctx.ui, client, engine, profile, saved, chat);
        const changed = profile.read();
        if (changed?.mode !== "fresh" || !changed.learning) learning.stop();
      } catch (error) {
        ctx.ui.notify(
          `Essence: ${clean(error instanceof Error ? error.message : "Unavailable.")}`,
          "warning",
        );
      }
    }
    // A person may spend longer than the session_start hook deadline reading
    // consent. The UI owns the dialog, not the startup event's lifetime.
    let dialog: Promise<void> | undefined;
    function open(ctx: ExtensionContext, startup: boolean) {
      if (!dialog) {
        const current = run(ctx, startup).finally(() => {
          if (dialog === current) dialog = undefined;
        });
        dialog = current;
      }
      return dialog;
    }
    pi.on("session_start", (_event, ctx) => {
      void open(ctx, true);
    });
    pi.on("session_before_compact", (_event, ctx) => {
      runtime?.capture(ctx, "PreCompact");
    });
    pi.on("auto_compaction_start", (_event, ctx) => {
      runtime?.capture(ctx, "PreCompact");
    });
    pi.on("session_compact", () => {
      runtime?.schedule();
    });
    pi.on("agent_end", () => {
      runtime?.schedule();
    });
    pi.on("session_stop", () => {
      runtime?.schedule();
    });
    pi.on("session_shutdown", (_event, ctx) => {
      lifecycle++;
      runtime?.capture(ctx, "SessionEnd");
      runtime?.stop(true);
    });
    pi.on("session_before_switch", (_event, ctx) => {
      runtime?.capture(ctx, "SessionEnd");
    });
    pi.on("session_switch", (_event, ctx) => {
      lifecycle++;
      dialog = undefined;
      runtime?.stop();
      void open(ctx, true);
    });
    pi.registerCommand("essence", {
      description: "Show or change this profile's Essence binding",
      handler: (_args, ctx) => open(ctx, false),
    });
  };
}
