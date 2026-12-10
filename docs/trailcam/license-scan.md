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
workspace manifests, or the npm example lockfile's license fields. Patched
packages require the installed manifest. Rust rows join locked, offline,
all-features metadata by name, version, and source, treating crates.io's
sparse and registry URLs as the same source. Path crates resolve within their
own Cargo project; members declaring `license.workspace = true` inherit the
workspace license. Lock-only crates can use exact-version cached crates.io
manifests. Lockfiles do not contain all license declarations, so the scanner
needs the local metadata prepared below. It makes no network requests.

Both ecosystems use [`license-policy.toml`](../../scripts/trailcam/license-policy.toml).
`MPL-2.0` is allowed; GPL, AGPL, LGPL, SSPL, and unknown licenses are not.
An `AND` expression must meet every obligation; an `OR` expression needs one
allowed branch. A `WITH` exception must match in full. An optional copyleft
branch does not block a permissive alternative.

Dan can record a new approval in `scripts/trailcam/license-decisions.toml`:
replace `decision = []` with a `[[decision]]` entry specifying `ecosystem`
(`npm` or `Rust`), `name`, `version`, `source` (the JSON `source` field),
`license` (the exact declared expression), and `reason` (decision and
distribution obligations). Missing or unknown licenses cannot be approved.
The separate `deny.toml` policy is unchanged.

## CI and local usage

Trailcam CI prepares dependency metadata separately before the offline gate,
including optional packages for other targets. To prepare a connected checkout:

```sh
bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*'
(cd site && bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*')
(cd .omp/tools && bun install --frozen-lockfile --ignore-scripts --linker hoisted --os='*' --cpu='*')
cargo fetch --locked
cargo fetch --locked --manifest-path sdk/rust/omp-rpc/Cargo.toml
```

Then run the offline gate from the root:

```sh
bun run license:scan --report
```

- **0:** every locked license is established and allowed or has a written approval.
- **1:** a license is unknown or disallowed, or offline Cargo metadata failed.
- **2:** bad invocation or an input/output error.

`--report` writes `docs/trailcam/licenses.md` and `docs/trailcam/licenses.json`
even on exit 1. Both list package identities, licenses, policy results, summary
counts, and Cargo metadata errors. Notices from existing upstream distributions
may be shown separately as provisional evidence; they never satisfy the gate.
The generated files are not tracked; CI uploads both as
`trailcam-dependency-licenses`. Omit `--report` for an exit code and console
summary only.

## Release notices

```sh
bun run license:scan --notices
```

`--notices` writes `THIRD-PARTY-NOTICES` only after the same checks as CI pass.
It uses the same inventory and includes package-provided license and notice
text where present, flagging entries that have no collected text. For release,
retain the existing CLI and native component notices, account for any missing
texts for shipped packages, and fulfill any package-specific approval
conditions. This inventory is broader than any one artifact and is not a
replacement for the artifact's existing notices.
