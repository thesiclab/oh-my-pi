# Essence in Trailcam

Trailcam never runs an Essence installer at startup. The packaged CLI pins the separate [Essence 3.8.0 companion](https://github.com/thesiclab/essence/tree/v3.8.0), which speaks protocol v1. The historical 3.7.0 hook installer cannot serve native requests. When the companion is missing or incompatible, `/essence` explains why and ordinary chat remains available.

On its first interactive, persistent run with a compatible companion, a profile can start fresh, bind an existing store read-only, or turn Essence off. Setup discloses the path, scope and chat model before creating a store or saving consent. Setup sends nothing to a provider. Learning is off.

`/essence` shows the current binding, store format and engine version. Disconnecting leaves all files intact. Canceling does not change your choice. A fresh store is separate for each profile; an explicitly selected existing path can be shared and is never migrated by Trailcam.

## Optional session learning

Open **/essence → Learning** on a fresh writable store to consent to a synthesis provider, wire model, endpoint and credential or routing configuration, and to choose review or automatic application. This consent is separate from normal chat. An older consent or a changed route needs renewed consent. If trusted imported hooks also handle a learning event, identify which should own it; changes to those hooks also require renewed consent.

At compaction or session end, Trailcam saves range identifiers and integrity proofs, not conversation text, in a private local queue. New visible user and final assistant text from an admitted range can be sent with selected store excerpts on idle or the next eligible launch. Tool results, attachments, hidden instructions, workers, and pre-consent history are excluded. The synthesis model has no tools. Changing the binding, scope, or synthesis consent invalidates old work.

Use **Pause** to stop capture and dispatch, **Preview next range** to inspect the exact outbound JSON without contacting the provider or refreshing credentials, or **Cancel queued ranges** to discard work. Retry can send unsent work; for a possibly sent request it only checks for a recorded proposal and recovers a pending automatic approval. Neither cancellation nor disconnect can recall an already sent request. Unsafe work is quarantined without changing the chat journal.

## Browse memory

Use `/essence browse` to open the portrait, a landscape, a stroke, a brush or a sketchbook month. Use the arrow keys to scroll a document and `n` or `p` to move between pages. `l` opens a linked description. Trailcam displays strokes and brushes as text; it never runs them.

In a writable landscape, press `t` to edit its triggers, one per line. If the landscape changes while the editor is open, reopen it and edit the new version. `/essence sketch` opens the monthly archive or appends a timestamped note to the current month. Press `/` inside a month to search that month. Neither browsing nor appending sends text to a provider.

`/essence context` controls what reaches chat. It starts off, including for profiles bound by older clients. Choose identity alone or identity plus an action-rules landscape, and confirm the chat model and endpoint. Trailcam reloads them on start, resume, session switch and compaction. It matches additional landscape triggers against the current prompt locally. At most 16 KiB of memory accompanies a main chat request to the approved destination. Use the same menu to inspect omitted material locally. `/essence context off` revokes sharing even when the companion or store is unavailable, without disconnecting the store. Turning sharing off cannot recall text already sent.

## Setup and opt-out

- `TRAILCAM_NO_ESSENCE=1 trailcam` skips both first-run setup and the built-in adapter. Export the variable to keep it off across launches. This never removes existing data. To leave the optional package out of an npm installation, use `npm install --global --omit=optional @thesiclab/trailcam` (this omits all optional dependencies).
- The native client invokes only the package-local companion with the system Python 3. It does not search the workspace or `PATH`, install packages, or download anything. There is no automatic fallback to legacy hooks.
- The companion package and the directories leading to it must be owned by your account or root and protected against other users replacing them. Keep your home and store directories non-writable by other users. If a bound store directory is replaced, use `/essence` to inspect and bind it again or disconnect.
- `--no-extensions`, `--no-tools`, and an explicit `--trusted-extension` allowlist suppress automatic setup and loading. `disableAllHooks: true` in the hook settings disables hook execution.
- Unattended runs do not ask for consent. Private (`--no-session`) runs do not activate the built-in store or legacy adapter. Source checkouts cannot activate the native companion.

## Existing installations and trust

For the legacy hook adapter, data defaults to `~/.trailcam/essence` and the trusted settings file is `~/.trailcam/essence-hooks.json`. To select a legacy installation explicitly, use the launch environment:

```sh
ESSENCE_DIR="$HOME/essence" ESSENCE_HOOKS_FILE="$HOME/essence-hooks.json" trailcam
```

Both paths can be absolute, `~/` paths or relative to the launch directory. Project dotenv cannot select either path. Trailcam does not automatically read Claude Code settings. Remove a previous explicit `--extension` argument for a standalone adapter. An admitted copy at the old user extension path takes precedence over the builtin.

Hook settings contain executable Bash commands. The default settings file must be outside the project, non-symlinked, owned by you and not writable by other users. Selecting another file explicitly means trusting its commands. Use absolute paths to hook scripts: they run in the session's working directory. Only command hooks are supported. Neither setup nor the adapter requests the network; hooks can, including through an ordinary model follow-up. See [network defaults](network.md).

For a persisted session, `<session-file>.essence-hooks` holds the private Claude-shaped transcript for Essence's readers. It can contain prompts, tool inputs and tool results. Keep it private and remove it with its session. `--no-session` has no sidecar.

## Review and checks

Open **Changes → Learned changes** to see each proposal’s source range, model, reason and exact edits. Approve or reject from the diff; Escape leaves it pending. **Undo history** previews the reverse edit. Undo refuses to overwrite later edits and never resends the original range. To retry a failed or unconfirmed synthesis, use **Retry failed learning…**, choose the range and confirm the destination.

In **Checks**, turn on the master switch and choose the individual rules. Each rule shows its reason and any examples. If a trusted imported Stop hook overlaps, choose the owner; keep unrelated hooks. A native rule can request one correction at main-session settlement. The original answer may already be on screen. Interrupting stops the correction; the last fired rule and its outcome appear in `/essence`.

## Licenses

Only the OMP adapter (`adapters/omp/essence-hooks.ts`) was relicensed MIT for bundling. See [the adapter's notice](../../packages/coding-agent/ESSENCE-THIRD-PARTY-NOTICES.txt). The starter, hooks and synthesis code remain in the separate AGPL-3.0-or-later Essence package; none are part of Trailcam's MIT tarball.
