#!/usr/bin/env bash
set -euo pipefail

if (( $# != 2 )); then
  printf 'Usage: %s <upstream-tag-or-commit> <merged-tree>\n' "$0" >&2
  exit 2
fi

upstream=$(git rev-parse --verify --end-of-options "$1^{tree}")
merged=$(git rev-parse --verify --end-of-options "$2^{tree}")

failed=0
for required in LICENSE NOTICE.md; do
  entry=$(git ls-tree "$merged" -- "$required")
  case "$entry" in
    '100644 blob '*|'100755 blob '*) ;;
    *) printf 'Missing regular file: %s\n' "$required"; failed=1 ;;
  esac
done

# Compare modes and object IDs, not just the text. Additions are allowed.
git diff-tree -r --no-commit-id --no-renames --name-only -z --diff-filter=MDT \
  "$upstream" "$merged" -- ':(glob)**/LICENSE*' ':(glob)**/NOTICE*' \
  ':(glob)**/COPYING*' ':(glob)**/THIRD-PARTY-NOTICES*' |
  (
    while IFS= read -r -d '' file; do
      printf 'Upstream license or notice removed or changed: %q\n' "$file"
      failed=1
    done
    exit "$failed"
  )
