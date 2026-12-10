# Trailcam deviations

## Issue #11

- The base has no separate Trailcam preload or bundled extension directory. The new `trailcam` source launcher is opt-in by entry point; it does not rename or alter the default behavior of upstream package or release binaries. It requires Bun and an installed source checkout for ordinary agent commands. `trust` itself needs no installed dependencies. Invoke the source launcher directly from the checkout or put the checkout in `PATH` (not a symlink to the launcher).
- No standalone Trailcam release artifact is produced by the unchanged upstream build command. A fork build can use the existing compiler with `trailcam-entry.ts` as its entrypoint; that packaging was not verified here.
- Existing, eagerly admitted factories and MCP connections are not revoked in place. Restart to apply an allowlist removal to them. Entry checks are not a sandbox, dependency graph verifier, or atomic open-and-execute operation.
- The small upstream patch does not mediate separate readers that bypass extension/module and capability discovery: examples include direct config overlays and command-backed `models.yml` or auth-broker settings, auto-selected LSP/DAP/Python binaries, git/worktree hooks, shell rc/direnv, and plugin install lifecycle scripts. A source hook whose binary or dependencies are started by another interpreter is only admitted by its recorded source path, not transitively. This is not full coverage of the first attempt's broader inventory.
- The offline verification checkout lacks the workspace install, generated assets and native addon. The 1,160-pass baseline and the integrated session-level trust test need a prepared checkout; see the verification summary for actual results.

## Issue #9: dependency license scan

The [license inventory](docs/trailcam/licenses.md) records every locked npm and Rust package, not just packages in a single artifact. The lockfile scan uses `deny.toml` without requiring a system installation of cargo-deny. [Distribution holds](scripts/trailcam/license-decisions.toml) keep unresolved policy decisions visible in CI and block release packaging. They do not relicense or approve any dependency.
