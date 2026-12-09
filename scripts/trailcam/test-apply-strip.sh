#!/usr/bin/env bash
set -euo pipefail

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
strip=$script_dir/apply-strip.sh
manifest=$script_dir/strip-paths.txt
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT
export TMPDIR=$tmp
cd -- "$tmp"
git init -q

paths=()
while IFS= read -r path; do
	[[ -z $path || $path == \#* ]] || paths+=("$path")
done < "$manifest"
for path in "${paths[@]}"; do
	mkdir -p -- "${path%/*}"
	printf 'strip\n' > "$path"
done
neighbor=${paths[0]}.keep
printf 'keep\n' > "$neighbor"
git add -- "${paths[@]}" "$neighbor"
original=$(git write-tree)

stripped=$(cd crates && "$strip" "$original")
[[ $(git ls-tree -r --name-only "$stripped") == "$neighbor" ]]
[[ $(git show "$stripped:$neighbor") == keep ]]
[[ $(git write-tree) == "$original" ]]
[[ -z $(git diff --name-only) ]]
[[ $("$strip" "$stripped") == "$stripped" ]]
printf 'ok 1 - tree mode removes exactly the manifest, without changing the checkout or index\n'

rm -- "${paths[0]}"
ln -s nowhere "${paths[0]}"
(cd crates && "$strip" --worktree)
for path in "${paths[@]}"; do
	[[ ! -e $path && ! -L $path ]]
done
[[ $(< "$neighbor") == keep ]]
[[ $(git write-tree) == "$original" ]]
"$strip"
printf 'ok 2 - worktree mode removes files and dangling symlinks without staging, and is idempotent\n'

mkdir -- "${paths[0]}"
printf 'keep\n' > "${paths[0]}/child"
if "$strip" >out 2>err; then
	printf 'expected worktree mode to reject a listed directory\n' >&2
	exit 1
fi
[[ $(< "${paths[0]}/child") == keep ]]
git rm --cached -q -- "${paths[0]}"
git add -- "${paths[0]}/child"
with_directory=$(git write-tree)
if "$strip" "$with_directory" >out 2>err; then
	printf 'expected tree mode to reject a listed directory\n' >&2
	exit 1
fi
[[ ! -s out && $(git show "$with_directory:${paths[0]}/child") == keep ]]
printf 'ok 3 - neither mode recursively removes a directory at a listed path\n'

mv -- crates relocated
ln -s relocated crates
if "$strip" >out 2>err; then
	printf 'expected worktree mode to reject a symlink parent\n' >&2
	exit 1
fi
[[ $(< "relocated/${neighbor#crates/}") == keep ]]
printf 'ok 4 - worktree mode rejects symlink parents\n'
