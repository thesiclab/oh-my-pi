#!/usr/bin/env bash
# Called inside an unprivileged, credential-free loopback-only runner.
set -euo pipefail
result=$(realpath -m -- "$5")
for arg in "$@"; do
  if [[ "$arg" == --candidate-registry ]]; then echo 'Testing unpublished candidate bytes, not public registry availability.' >&2; fi
done
python3 -IBS scripts/trailcam/essence-pair.py "$@"
export TEST_TRAILCAM_BIN="$result/prefix/node_modules/.bin/trailcam"
export TEST_ESSENCE_ENTRY="$result/prefix/node_modules/@thesiclab/essence/scripts/essence-protocol.py"
export TEST_ESSENCE_LEGACY_RECEIPT="$result/legacy-receipt.json"
export TEST_PAIR_RELEASE=1
for required in "$TEST_TRAILCAM_BIN" "$TEST_ESSENCE_ENTRY" "$TEST_ESSENCE_LEGACY_RECEIPT"; do test -f "$required"; done
exec bun test packages/coding-agent/test/trailcam/essence-installed-pair.test.ts
