#!/usr/bin/env bash
set -euo pipefail

# Ubuntu x86_64 runner; use the official release asset, never a runner's Bun.
bun_version=1.4.5
asset=bun-linux-x64.zip
release=bun-v$bun_version
workspace=$(mktemp -d)
trap 'rm -rf -- "$workspace"' EXIT

# Read the optional header from stdin so the token stays out of curl's arguments.
curl --fail --silent --show-error --location \
  "https://api.github.com/repos/oven-sh/bun/releases/tags/$release" \
  --header @- --output "$workspace/release.json" <<< "${GITHUB_TOKEN:+Authorization: Bearer $GITHUB_TOKEN}"
unset GITHUB_TOKEN
digest=$(jq -er --arg asset "$asset" '
  [.assets[] | select(.name == $asset) | .digest]
  | select(length == 1) | .[0] | strings | select(test("^sha256:[0-9a-f]{64}$"))
' "$workspace/release.json")
curl --fail --silent --show-error --location \
  "https://github.com/oven-sh/bun/releases/download/$release/$asset" \
  --output "$workspace/$asset"
(cd "$workspace" && printf '%s  %s\n' "${digest#sha256:}" "$asset" | sha256sum --check --strict)
unzip -q "$workspace/$asset" -d "$workspace"
export PATH="$workspace/${asset%.zip}:$PATH"
test -x "$workspace/${asset%.zip}/bun"
test "$(bun --version)" = "$bun_version"

bun install --frozen-lockfile
OMP_NATIVE_BUILD_BACKEND=cargo OMP_NATIVE_CARGO_PROFILE=ci bun run build:native
if jq -e '.scripts["ci:test:smoke"] | type == "string"' package.json >/dev/null; then
  bun run ci:test:smoke
else
  # Older manifests: upstream's targeted native-addon CI tests exercise the build.
  bun run ci:test:ts:native
fi

# Release packaging reuses the verified Bun on this PATH.
if (( $# )); then
  "$@"
fi
