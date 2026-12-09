# Trailcam deviations

## Issue #9: dependency license scan

- This checkout has no installed Rust toolchain, Cargo registry cache, or
  `cargo-deny` binary. Offline `cargo metadata` fails in rustup before Cargo
  starts. Bun's local cache supplies only a subset of locked dependencies;
  there is no `node_modules` tree. Dependencies could not be fetched.
- The checked-in audit uses exact-version manifest data where available and
  labels additional evidence from existing upstream notices. Unknown and
  non-allowed licenses remain flagged for Dan. No unknown license was guessed
  or approved, and no dependency was removed. A clean full scan and a real
  release `THIRD-PARTY-NOTICES` require provisioned dependency metadata and
  resolution of the remaining flags. The offline gate fails closed meanwhile.
- CI workflow wiring is intentionally not part of this patch, per issue #7.
  The command and exit codes are documented in
  [the scanner guide](docs/trailcam/license-scan.md). The upstream Rust
  cargo-deny job and allow list were left intact.
