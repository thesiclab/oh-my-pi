# Essence in Trailcam

Trailcam never runs an Essence installer at startup. The native client needs a separately installed [Essence](https://github.com/thesiclab/essence) companion that speaks protocol v1. The historical 3.7.0 npm pin is not a v1 engine. When the companion is missing or incompatible, `/essence` explains why and ordinary chat remains available.

On its first interactive, persistent run with a compatible companion, a profile can start fresh, bind an existing store read-only, or turn Essence off. Setup discloses the path, scope and chat model before creating a store or saving consent. Setup sends nothing to a provider. Learning is off.

`/essence` shows the current binding, store format and engine version. Disconnecting leaves all files intact. Canceling does not change your choice. A fresh store is separate for each profile; an explicitly selected existing path can be shared and is never migrated by Trailcam.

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

## Licenses

Only the OMP adapter (`adapters/omp/essence-hooks.ts`) was relicensed MIT for bundling. See [the adapter's notice](../../packages/coding-agent/ESSENCE-THIRD-PARTY-NOTICES.txt). The starter, hooks and synthesis code remain in the separate AGPL-3.0-or-later Essence package; none are part of Trailcam's MIT tarball.
