# Essence in Trailcam

The Trailcam npm package installs [`@thesiclab/essence`](https://github.com/thesiclab/essence) as a separate optional dependency by default. On the first session, Trailcam runs that package's local installer. It creates a starter portrait, a sketchbook and hook settings under `~/.trailcam`. No extension flag, `trailcam trust` approval, existing profile or model request is needed for setup. No personal portrait or private hooks ship with either package.

The portrait describes the agent; landscapes describe its working context. The built-in adapter runs the configured hooks on session, prompt, tool and compaction events. Essence owns its hooks and synthesis. Synthesis through Trailcam also requires a runner with the local-files-only capability; the adapter does not replace that check.

Session-start and prompt hooks deliver additional context to the model as hidden messages. Successful prompt hooks leave your typed or queued text unchanged and do not trigger another turn. A denied prompt still shows the hook's reason and is not submitted.

## Setup and opt-out

- `TRAILCAM_NO_ESSENCE=1 trailcam` skips both first-run setup and the built-in adapter. Export the variable to keep it off across launches. This never removes existing data. To leave the optional package out of an npm installation, use `npm install --global --omit=optional trailcam` (this omits all optional dependencies).
- Setup uses the companion package installed alongside Trailcam. It never downloads missing files during startup. Its installer requires Bash, Python 3.8+, jq, shasum, sha256sum and GNU stat. If setup fails, Trailcam reports why and starts without the adapter. When the companion version changes, its installer refreshes package-owned files and preserves user edits.
- `--no-extensions`, `--no-tools`, and an explicit `--trusted-extension` allowlist suppress automatic setup and loading. `disableAllHooks: true` in the hook settings disables hook execution.
- On a source checkout or an installation without the optional package, the adapter still works with an existing Essence installation. Without a usable local installation it stays silent.

## Existing installations and trust

Data defaults to `~/.trailcam/essence`. The trusted settings file is `~/.trailcam/essence-hooks.json`. To select an existing installation instead of setting up the starter, use the launch environment:

```sh
ESSENCE_DIR="$HOME/essence" ESSENCE_HOOKS_FILE="$HOME/essence-hooks.json" trailcam
```

Both paths can be absolute, `~/` paths or relative to the launch directory. Project dotenv cannot select either path. Trailcam does not automatically read Claude Code settings. Remove a previous explicit `--extension` argument for a standalone adapter. An admitted copy at the old user extension path takes precedence over the builtin.

Hook settings contain executable Bash commands. The default settings file must be outside the project, non-symlinked, owned by you and not writable by other users. Selecting another file explicitly means trusting its commands. Use absolute paths to hook scripts: they run in the session's working directory. Only command hooks are supported. Neither setup nor the adapter requests the network; hooks can, including through an ordinary model follow-up. See [network defaults](network.md).

For a persisted session, `<session-file>.essence-hooks` holds the private Claude-shaped transcript for Essence's readers. It can contain prompts, tool inputs and tool results. Keep it private and remove it with its session. `--no-session` has no sidecar.

## Licenses

Only the OMP adapter (`adapters/omp/essence-hooks.ts`) was relicensed MIT for bundling. See [the adapter's notice](../../packages/coding-agent/ESSENCE-THIRD-PARTY-NOTICES.txt). The starter, hooks and synthesis code remain in the separate AGPL-3.0-or-later Essence package; none are part of Trailcam's MIT tarball.
