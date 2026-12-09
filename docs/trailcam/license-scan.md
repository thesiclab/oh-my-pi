# Trailcam license scan

Run these commands from the repository root with Bun 1.4.4 or later.

## Scope and policy

The scan inventories every resolution in the root, `site`, and `.omp/tools`
Bun lockfiles, the npm extension example lockfile, and both Cargo lockfiles
(the root workspace and standalone Rust RPC SDK). This includes development,
build, optional, and alternate-platform dependencies. Add any new standalone
lockfile to the corresponding list in the scanner. Vendored assets not in
these lockfiles, including the Gemma tokenizer data tracked in #8, are outside
this scan; keep the existing component notices.

Bun rows use matching installed or cached `package.json` name and version,
workspace manifests, or the example lockfile's license fields. Patched packages
require the installed manifest. Rust rows join Cargo's locked, offline,
all-features metadata to the lockfile by name, version, and source. Locked
crates outside the resolved graph can use exact-version cached registry
manifests; workspace packages can use the checked-out manifests. No network
requests are made by the scanner.

Both ecosystems use `deny.toml`'s allow list. Every obligation in an `AND`
expression must be allowed; an `OR` expression needs one allowed branch. A
`WITH` exception is part of the license and must match in full. An optional
copyleft branch does not block a permissive alternative. Unavoidable copyleft,
custom terms, and missing declarations fail unless the exact known expression
has a written approval. The existing Rust `uluru@3.1.0` exception remains scoped
to that release. No global license was added or removed.

Dan can record a new approval in `scripts/trailcam/license-decisions.toml`:
replace `decision = []` with a `[[decision]]` entry specifying `ecosystem`
(`npm` or `Rust`), `name`, `version`, `source` (the part of the report's last
column before the semicolon), `license` (the exact declared expression), and
`reason` (decision and distribution obligations). A report flag is not an
approval, and a missing declaration cannot be approved by writing `Unknown`.
For Rust, the upstream `cargo deny` job must also accept any approval; use
`deny.toml`'s crate exception mechanism where it can express the decision.

## CI command (issue #7)

Prepare the dependency metadata in the job's dependency setup, including
optional packages for other targets. On a connected runner:

```sh
bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*'
(cd site && bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*')
(cd .omp/tools && bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*')
cargo fetch --locked
cargo fetch --locked --manifest-path sdk/rust/omp-rpc/Cargo.toml
```

Then run the offline gate:

```sh
bun scripts/trailcam/license-scan.ts
```

- **0:** every locked license is established and allowed or has a written approval.
- **1:** one or more licenses are unknown or not allowed, or offline Cargo metadata failed. This blocks CI even for previously flagged packages.
- **2:** bad invocation or an input/output error. This also blocks CI.

Keep the existing upstream cargo-deny check (`cargo deny --locked --offline
check licenses sources`). It validates Rust policy beyond the fallback scanner,
including source policy and whether exceptions are unused. No new workflow is
part of issue #9.

## Audit and release output

```sh
bun scripts/trailcam/license-scan.ts --report
bun scripts/trailcam/license-scan.ts --notices
```

`--report` writes [the audit inventory](licenses.md) even when it exits 1. In
this mode only, the checked-in upstream CLI and native notices provide evidence
for exact versions whose manifests are unavailable. This evidence can identify
the license used by an upstream distribution, not necessarily the full
publisher expression. The report labels it separately. The CI gate and release
mode do not use this evidence to pass a missing-metadata check.

`--notices` writes `THIRD-PARTY-NOTICES` only after the same checks as CI pass.
It uses the same inventory and includes package-provided license and notice
text where present, flagging entries that have no collected text. For release,
retain the existing CLI and native component notices, account for any missing
texts for shipped packages, and fulfill any package-specific approval
conditions. This inventory is broader than any one artifact and is not a
replacement for the artifact's existing notices.
