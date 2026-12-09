#!/usr/bin/env bash
set -euo pipefail

# Run from the target repository (or a subdirectory).
# With no argument or --worktree, delete from the working tree without staging.
# With a tree-ish, print a new tree ID without touching the worktree or index.
fail() {
	printf 'apply-strip: %s\n' "$*" >&2
	exit 1
}

(( $# <= 1 )) || fail 'usage: apply-strip.sh [--worktree | <tree-ish>]'
manifest=$(dirname -- "${BASH_SOURCE[0]}")/strip-paths.txt
paths=()
while IFS= read -r path || [[ -n $path ]]; do
	case $path in
		''|\#*) continue ;;
		/*|*/|*//*|*[$'\r\t']*) fail "invalid manifest path: $path" ;;
	esac
	case /$path/ in
		*/./*|*/../*|*/.git/*) fail "invalid manifest path: $path" ;;
	esac
	paths+=("$path")
done < "$manifest"
(( ${#paths[@]} > 0 )) || fail 'empty strip manifest'

if [[ $# == 0 || $1 == --worktree ]]; then
	root=$(git rev-parse --show-toplevel)
	cd -- "$root"
	# Check every parent first. A symlink could redirect an exact path outside
	# the worktree; a directory at a listed path must not be removed recursively.
	for path in "${paths[@]}"; do
		parent=$path
		while [[ $parent == */* ]]; do
			parent=${parent%/*}
			[[ ! -L $parent ]] || fail "symlink parent of $path: $parent"
		done
		if [[ ! -L $path && -d $path ]]; then
			fail "listed path is a directory: $path"
		fi
	done
	rm -f -- "${paths[@]}"
	for path in "${paths[@]}"; do
		[[ ! -e $path && ! -L $path ]] || fail "path still exists: $path"
	done
else
	source_tree=$(git rev-parse --verify --end-of-options "$1^{tree}")
	tmp=$(mktemp -d)
	trap 'rm -rf -- "$tmp"' EXIT
	export GIT_INDEX_FILE=$tmp/index
	git read-tree "$source_tree"
	# --index-info uses repo-relative literal paths even from a subdirectory.
	zero_oid=${source_tree//?/0}
	for path in "${paths[@]}"; do
		printf '0 %s\t%s\0' "$zero_oid" "$path"
	done | git update-index -z --index-info
	tree=$(git write-tree)
	for path in "${paths[@]}"; do
		if git cat-file -e "$tree:$path" 2>/dev/null; then
			fail "path still exists: $path"
		fi
	done
	printf '%s\n' "$tree"
fi
