#!/usr/bin/env bash
set -euo pipefail
export LC_ALL=C

fail() { printf '%s\n' "$*" >&2; exit 1; }

tag_pattern='^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
tag=${1:-}
if (( $# > 1 )) || [[ -n $tag && ! $tag =~ $tag_pattern ]]; then
  printf 'Usage: %s [vX.Y.Z]\n' "$0" >&2
  exit 2
fi

phase=${SYNC_PHASE:-all}
case "$phase" in all|validate|publish) ;; *) fail "Invalid SYNC_PHASE: $phase" ;; esac
repo=${GH_REPO:-${GITHUB_REPOSITORY:-thesiclab/trailcam}}
upstream_url=${UPSTREAM_URL:-https://github.com/can1357/oh-my-pi.git}
script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)
dry_run=${DRY_RUN:-0}
marker=.trailcam/upstream.json
cd -- "$(git rev-parse --show-toplevel)"

# Keep checkout credentials out of the build worktree. Authenticate only origin operations.
origin_git() {
  git -c credential.https://github.com.helper= \
    -c 'credential.https://github.com.helper=!gh auth git-credential' "$@"
}

if [[ $dry_run != 1 ]]; then
  origin_git fetch --no-tags origin +refs/heads/main:refs/remotes/origin/main
  git fetch --no-tags --prune "$upstream_url" '+refs/tags/*:refs/upstream-tags/*'
else
  # Use cached refs, even in a checkout that would otherwise fetch missing objects.
  export GIT_ALLOW_PROTOCOL=
fi
main=$(git rev-parse --verify refs/remotes/origin/main)
if [[ -z $tag ]]; then
  tags=$(git for-each-ref --sort=-version:refname --format='%(refname:strip=2)' refs/upstream-tags/)
  while IFS= read -r candidate; do
    if [[ $candidate =~ $tag_pattern ]]; then
      tag=$candidate
      break
    fi
  done <<< "$tags"
  [[ -n $tag ]] || fail 'No upstream tags matching vX.Y.Z'
fi
tag_commit=$(git rev-parse --verify "refs/upstream-tags/$tag^{commit}")
printf 'Upstream release: %s (%s)\n' "$tag" "$tag_commit"

if [[ $phase == publish ]]; then
  [[ $main == "${SYNC_EXPECT_MAIN:?}" && $tag_commit == "${SYNC_EXPECT_UPSTREAM:?}" ]] ||
    fail 'main or the upstream tag changed during validation; rerun the workflow'
fi

previous_tag=
if git cat-file -e "$main:$marker" 2>/dev/null; then
  recorded=$(git show "$main:$marker")
  base=$(jq -er '.commit | strings | select(test("^[0-9a-f]{40}$"))' <<< "$recorded") ||
    fail "Invalid upstream commit in main:$marker"
  previous_tag=$(jq -er --arg pattern "$tag_pattern" '.tag | strings | select(test($pattern + "\\z"))' <<< "$recorded") ||
    fail "Invalid upstream tag in main:$marker"
  [[ $(git cat-file -t "$base") == commit ]] || fail "Upstream commit $base from main:$marker is unavailable"
  if [[ $tag == "$previous_tag" && $tag_commit == "$base" && -z ${1:-} ]]; then
    printf 'up to date\n'
    exit 0
  fi
  if [[ $tag == "$previous_tag" ]] || ! printf '%s\n' "$previous_tag" "$tag" | sort -V -C; then
    fail "Selected tag $tag must be newer than recorded tag $previous_tag"
  fi
else
  base=$(git merge-base "$main" "$tag_commit")
fi
if [[ -z $previous_tag && $tag_commit == "$base" ]]; then
  printf 'up to date\n'
  exit 0
fi
printf 'Merge base: %s\n' "$base"

sync_branch=sync/$tag
ready_title="Sync ready: $tag"
find_open_issue() {
  gh api --method GET "repos/$repo/issues" --paginate -f state=open -F per_page=100 |
    jq -sr --arg title "$1" 'first(.[][] | select(.title == $title and (has("pull_request") | not)) | .number) // empty'
}

if [[ $phase == validate ]]; then
  printf 'tag=%s\nmain=%s\nupstream=%s\n' "$tag" "$main" "$tag_commit" >> "${GITHUB_OUTPUT:?}"
elif [[ $dry_run != 1 ]]; then
  open_pr=$(gh api --method GET "repos/$repo/pulls" -f state=open \
    -f "head=${repo%%/*}:$sync_branch" --jq '.[0].number // empty')
  if [[ -n $open_pr ]]; then
    printf 'Sync PR #%s is already open for %s\n' "$open_pr" "$tag"
    exit 0
  fi
  open_issue=$(find_open_issue "$ready_title")
  if [[ -n $open_issue ]]; then
    printf 'Sync ready issue #%s is already open for %s\n' "$open_issue" "$tag"
    exit 0
  fi
fi

tmp=$(mktemp -d)
worktree=$tmp/worktree
# Invoked by the EXIT trap.
# shellcheck disable=SC2317
cleanup() {
  local status=$?
  if [[ -d $worktree ]]; then
    git worktree remove --force "$worktree" || status=1
  fi
  rm -rf -- "$tmp"
  exit "$status"
}
trap cleanup EXIT

report_issue() {
  local title=$1 body=$2 issue
  if [[ $phase == validate || $dry_run == 1 ]]; then
    printf '%s\n' "$title" >&2
    if [[ $phase != validate ]]; then
      printf '%s\n' "$body" >&2
    fi
    return
  fi
  issue=$(find_open_issue "$title") || return
  if [[ -n $issue ]]; then
    gh issue comment --repo "$repo" "$issue" --body "$body"
  else
    gh issue create --repo "$repo" --title "$title" --body "$body"
  fi
}

git_status=0
git merge-tree --write-tree --merge-base="$base" --name-only --no-messages -z \
  "$main" "$tag_commit" > "$tmp/merge" || git_status=$?
mapfile -d '' -t merge_result < "$tmp/merge"
case $git_status in
  0) raw_tree=${merge_result[0]} ;;
  1)
    conflicts=$(for file in "${merge_result[@]:1}"; do
      if [[ -n $file ]]; then printf '    %q\n' "$file"; fi
    done)
    report_issue "Upstream sync conflict: $tag" $'Conflicted paths:\n\n'"$conflicts"
    exit 1
    ;;
  *) fail "git merge-tree failed with status $git_status" ;;
esac

# Use an isolated index to preserve Trailcam's workflows and record the upstream revision.
tree=$(
  set -e
  export GIT_INDEX_FILE="$tmp/index"
  git read-tree "$raw_tree"
  git ls-files -z -- .github/workflows | git update-index --force-remove -z --stdin
  if git cat-file -e "$main:.github/workflows" 2>/dev/null; then
    git read-tree --prefix=.github/workflows/ "$main:.github/workflows"
  fi
  marker_blob=$(jq -n --arg tag "$tag" --arg commit "$tag_commit" '{tag: $tag, commit: $commit}' |
    git hash-object -w --stdin)
  git update-index --add --replace --cacheinfo "100644,$marker_blob,$marker"
  git write-tree
)
if ! license_log=$(bash "$script_dir/check-tree.sh" "$tag_commit" "$tree" 2>&1); then
  report_issue "Upstream sync license check: $tag" "$license_log"
  exit 1
fi

subject="Sync to upstream $tag"

build_check=skipped
if [[ $phase == publish ]]; then
  if [[ -n ${SYNC_BUILD_FAILURE:-} ]]; then
    build_log=$(printf '%s' "$SYNC_BUILD_FAILURE" | base64 --decode)
    report_issue "Upstream sync build failed: $tag" "$build_log"
    exit 1
  fi
  [[ $tree == "${SYNC_EXPECT_TREE:-}" ]] || fail 'Merged tree did not pass validation; refusing to publish'
  build_check=${SYNC_EXPECT_BUILD_CHECK:-}
  case "$build_check" in passed|skipped) ;; *) fail 'Missing validated build result; refusing to publish' ;; esac
elif [[ $dry_run != 1 && ${SKIP_BUILD:-0} != 1 ]]; then
  build_commit=$(git -c user.name='Trailcam Upstream Sync' -c user.email='trailcam-sync@users.noreply.github.com' \
    commit-tree --no-gpg-sign "$tree" -p "$main" -m "$subject")
  git -c core.hooksPath=/dev/null worktree add --quiet --detach "$worktree" "$build_commit"
  if ! (cd -- "$worktree" && env -u GH_TOKEN -u GITHUB_TOKEN -u GH_ENTERPRISE_TOKEN \
    -u GITHUB_ENTERPRISE_TOKEN -u GITHUB_OUTPUT -u GITHUB_ENV -u GITHUB_PATH \
    -u GITHUB_STEP_SUMMARY -u GITHUB_STATE bash "$script_dir/build-check.sh") > "$tmp/build.log" 2>&1; then
    build_log=$(tail -n 100 "$tmp/build.log" | tail -c 48000 | sed 's/^/    /')
    if [[ $phase == validate ]]; then
      printf 'build_failure=%s\n' "$(printf '%s' "$build_log" | base64 -w0)" >> "$GITHUB_OUTPUT"
    fi
    report_issue "Upstream sync build failed: $tag" "$build_log"
    exit 1
  fi
  build_check=passed
fi

if [[ $phase == validate ]]; then
  printf 'tree=%s\nbuild_check=%s\n' "$tree" "$build_check" >> "$GITHUB_OUTPUT"
  exit 0
fi
if [[ $dry_run == 1 ]]; then
  printf 'DRY_RUN: tree %s; would publish %s from %s and open a Sync ready issue (build not run)\n' \
    "$tree" "$sync_branch" "$main"
  exit 0
fi

# Budget compact file-change JSON (including escaped paths), leaving room for the GraphQL envelope.
readonly MAX_CHUNK_BYTES=$((20 * 1000 * 1000 - 4096)) MAX_CHUNK_FILES=500
chunk=1
chunk_bytes=0
chunk_files=0
next_chunk() {
  chunk=$((chunk + 1))
  chunk_bytes=0
  chunk_files=0
}
queue_change() {
  local path=$1 oid=$2 bytes
  if [[ -n $oid ]]; then
    git cat-file blob "$oid" | base64 -w0 > "$tmp/blob"
    jq -cn --arg path "$path" --rawfile contents "$tmp/blob" '{path: $path, contents: $contents}' > "$tmp/change"
  else
    jq -cn --arg path "$path" '{path: $path}' > "$tmp/change"
  fi
  bytes=$(wc -c < "$tmp/change")
  if (( bytes > MAX_CHUNK_BYTES )); then
    report_issue "Upstream sync file exceeds commit limit: $tag" \
      "$(printf '    %q needs %s bytes; it cannot fit in one GraphQL commit.' "$path" "$bytes")"
    exit 1
  fi
  if (( chunk_files == MAX_CHUNK_FILES || chunk_bytes + bytes > MAX_CHUNK_BYTES )); then
    next_chunk
  fi
  cat "$tmp/change" >> "$tmp/chunk-$chunk"
  chunk_files=$((chunk_files + 1))
  chunk_bytes=$((chunk_bytes + bytes))
}

# Plan every chunk before creating a remote ref. Queue deletions before additions
# so a file displaced by a directory (or vice versa) is removed first.
git diff-tree -r --no-commit-id --no-renames --raw -z "$main" "$tree" > "$tmp/diff"
: > "$tmp/additions"
: > "$tmp/manual"
declare -A deleted_paths=() deleted_dirs=()
while IFS= read -r -d '' change && IFS= read -r -d '' path; do
  [[ $path != "$marker" ]] || continue
  read -r old_mode new_mode old_oid new_oid _ <<< "${change#:}"
  case "$old_mode:$new_mode" in
    120000:*|*:120000|160000:*|*:160000|000000:100755|100644:100755|100755:100644)
      printf '    %q (%s -> %s)\n' "$path" "$old_mode" "$new_mode" >> "$tmp/manual"
      ;;
  esac
  case "$old_mode:$new_mode" in
    *:000000)
      queue_change "$path" ''
      deleted_paths["$path"]=1
      parent=$path
      while [[ $parent == */* ]]; do
        parent=${parent%/*}
        deleted_dirs["$parent"]=1
      done
      ;;
    120000:*|160000:*|*:120000|*:160000) ;; # No GraphQL representation for these entries.
    *)
      if [[ $old_oid != "$new_oid" ]]; then
        printf '%s\0%s\0' "$path" "$new_oid" >> "$tmp/additions"
      fi
      ;;
  esac
done < "$tmp/diff"
deletion_chunk=$chunk
queue_addition() {
  local path=$1 oid=$2 parent=$1
  if (( chunk == deletion_chunk )); then
    # Do not rely on the API's ordering for file/directory replacements.
    if [[ -n ${deleted_dirs["$path"]:-} ]]; then
      next_chunk
    else
      while [[ $parent == */* ]]; do
        parent=${parent%/*}
        if [[ -n ${deleted_paths["$parent"]:-} ]]; then
          next_chunk
          break
        fi
      done
    fi
  fi
  queue_change "$path" "$oid"
}
while IFS= read -r -d '' path && IFS= read -r -d '' oid; do
  queue_addition "$path" "$oid"
done < "$tmp/additions"
queue_addition "$marker" "$(git rev-parse --verify "$tree:$marker")"

jq -n --arg ref "refs/heads/$sync_branch" --arg sha "$main" '{ref: $ref, sha: $sha}' |
  gh api --method POST "repos/$repo/git/refs" --input - >/dev/null
query=$(cat <<'GRAPHQL'
mutation($input: CreateCommitOnBranchInput!) {
  createCommitOnBranch(input: $input) {
    commit { oid }
  }
}
GRAPHQL
)
head=$main
commits=()
for (( i=1; i<=chunk; i++ )); do
  headline=$subject
  if (( chunk > 1 )); then
    headline+=" ($i/$chunk)"
  fi
  response=$(jq -cs --arg query "$query" --arg repo "$repo" --arg branch "$sync_branch" \
    --arg head "$head" --arg headline "$headline" '
      {query: $query, variables: {input: {
        branch: {repositoryNameWithOwner: $repo, branchName: $branch},
        expectedHeadOid: $head, message: {headline: $headline},
        fileChanges: {additions: map(select(has("contents"))), deletions: map(select(has("contents") | not))}
      }}}
    ' "$tmp/chunk-$i" | gh api graphql --input -)
  head=$(jq -er '.data.createCommitOnBranch.commit.oid | strings | select(test("^[0-9a-f]{40}$"))' <<< "$response") ||
    fail "GitHub did not return a commit OID for $headline"
  commits+=("$head")
done

branch_note="Branch: \`$sync_branch\`"

status=0
if [[ -s $tmp/manual ]]; then
  report_issue "Upstream sync needs manual mode change: $tag" \
    "$(printf '%s\n\nReview these executable-bit changes, symlinks, and submodules (old mode -> expected mode):\n\n%s' "$branch_note" "$(< "$tmp/manual")")" ||
    status=1
fi

origin_git fetch --no-tags origin "refs/heads/$sync_branch"
published_tree=$(git rev-parse --verify 'FETCH_HEAD^{tree}')
if [[ $published_tree != "$tree" ]]; then
  message=$(printf "Published tree \`%s\` does not match validated tree \`%s\` for \`%s\`." "$published_tree" "$tree" "$tag")
  printf '%s\n' "$message" >&2
  report_issue "Upstream sync tree mismatch: $tag" "$(printf '%s\n\n%s' "$branch_note" "$message")" || :
  status=1
elif [[ $(git rev-parse --verify 'FETCH_HEAD^{commit}') != "$head" ]]; then
  fail 'Published branch head changed before verification; refusing to report a ready sync'
fi

unverified=()
for oid in "${commits[@]}"; do
  if verification=$(gh api --method GET "repos/$repo/commits/$oid"); then
    if jq -e '.commit.verification.verified == true' <<< "$verification" >/dev/null; then
      continue
    fi
    reason=$(jq -r '.commit.verification.reason // "missing verification"' <<< "$verification")
  else
    reason='verification request failed'
  fi
  unverified+=("- \`$oid\`: $reason")
done
if (( ${#unverified[@]} )); then
  message=$(printf 'GitHub did not verify the signatures on these sync commits:\n\n'; printf '%s\n' "${unverified[@]}")
  printf '%s\n' "$message" >&2
  report_issue "Upstream sync signature verification failed: $tag" "$(printf '%s\n\n%s' "$branch_note" "$message")" || :
  status=1
fi
if (( status != 0 )); then exit "$status"; fi

if [[ $build_check == skipped ]]; then
  build_check='skipped (SKIP_BUILD=1)'
fi
if [[ $phase == publish ]]; then
  [[ ${GITHUB_RUN_ID:?} =~ ^[1-9][0-9]*$ ]] || fail 'Invalid workflow run ID'
  run_url="https://github.com/$repo/actions/runs/$GITHUB_RUN_ID"
fi
body=$(
  printf '%s\nUpstream tag: `%s`\nUpstream commit: `%s`\n' "$branch_note" "$tag" "$tag_commit"
  if [[ $phase == publish ]]; then
    printf 'Workflow run: %s\nFork head: `%s`\nValidated tree: `%s`\n' "$run_url" "$head" "$tree"
  fi
  if [[ -n $previous_tag ]]; then
    printf 'Compare: https://github.com/can1357/oh-my-pi/compare/%s...%s\n' "$previous_tag" "$tag"
  fi
  printf '\nChecks:\n- Merge: clean\n- License and notice: passed\n- Build: %s\n- Published tree: matches validation\n- Commit signatures: verified\n\nA maintainer opens the PR from this branch.\n' "$build_check"
)
issue=$(gh issue create --repo "$repo" --title "$ready_title" --body "$body")
printf '%s\n' "$issue"
if [[ $phase == publish && $build_check == passed ]]; then
  number=${issue##*/}
  [[ $number =~ ^[1-9][0-9]*$ && $issue == "https://github.com/$repo/issues/$number" ]] || fail 'Invalid ready issue URL'
  printf 'issue=%s\nhead=%s\ntree=%s\n' "$number" "$head" "$tree" >> "${GITHUB_OUTPUT:?}"
fi

# Keep the ready issue even if the label cannot be created or applied.
if gh api --silent "repos/$repo/labels/upstream-sync" 2>/dev/null ||
  gh label create --repo "$repo" upstream-sync --description 'Verified upstream sync branches'; then
  gh api --method POST "repos/$repo/issues/${issue##*/}/labels" --silent \
    --input - <<< '{"labels":["upstream-sync"]}' || printf 'Could not label %s\n' "$issue" >&2
fi
