#!/usr/bin/env bash
set -eEuo pipefail

sync=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)/upstream-sync.sh
sandbox=$(mktemp -d)
trap 'rm -rf -- "$sandbox"' EXIT

export GIT_ALLOW_PROTOCOL=file GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null
export GIT_AUTHOR_NAME=Test GIT_COMMITTER_NAME=Test
export GIT_AUTHOR_EMAIL=test@example.invalid GIT_COMMITTER_EMAIL=test@example.invalid
unset DRY_RUN SYNC_PHASE SYNC_EXPECT_MAIN SYNC_EXPECT_UPSTREAM SYNC_EXPECT_TREE SYNC_EXPECT_BUILD_CHECK SYNC_BUILD_FAILURE
export GH_REPO=fixture/trailcam SKIP_BUILD=1
mkdir "$sandbox/bin"
export PATH="$sandbox/bin:$PATH"

cat > "$sandbox/bin/gh" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >> "$GH_LOG"
printf '\n' >> "$GH_LOG"
case "$1 $2" in
  'api graphql')
    [[ "$*" == 'api graphql --input -' ]]
    count=$(find "$MUTATIONS" -name '*.json' | wc -l)
    number=$((count + 1))
    payload=$MUTATIONS/$number.json
    cat > "$payload"
    jq -e '.query | contains("createCommitOnBranch")' "$payload" >/dev/null
    [[ $(jq -r .variables.input.branch.repositoryNameWithOwner "$payload") == fixture/trailcam ]]
    ref=refs/heads/$(jq -er .variables.input.branch.branchName "$payload")
    [[ $ref == refs/heads/sync/* ]]
    parent=$(jq -er .variables.input.expectedHeadOid "$payload")
    [[ $(git --git-dir="$ORIGIN" rev-parse --verify "$ref") == "$parent" ]]

    export GIT_INDEX_FILE=$MUTATIONS/index
    git --git-dir="$ORIGIN" read-tree "$parent"
    git --git-dir="$ORIGIN" ls-tree -rz "$parent" > "$MUTATIONS/parent-tree"
    declare -A executable=()
    while IFS= read -r -d '' entry; do
      if [[ $entry == '100755 '* ]]; then executable["${entry#*$'\t'}"]=1; fi
    done < "$MUTATIONS/parent-tree"
    jq -rj '.variables.input.fileChanges.deletions[] | .path, "\u0000"' "$payload" > "$MUTATIONS/deletions"
    jq -rj '.variables.input.fileChanges.additions[] | .path, "\u0000", .contents, "\u0000"' "$payload" > "$MUTATIONS/additions"
    {
      while IFS= read -r -d '' path; do
        git --git-dir="$ORIGIN" cat-file -e "$parent:$path"
        printf '0 %040d\t%s\0' 0 "$path"
      done < "$MUTATIONS/deletions"
      while IFS= read -r -d '' path && IFS= read -r -d '' contents; do
        blob=$(printf '%s' "$contents" | base64 --decode | git --git-dir="$ORIGIN" hash-object -w --stdin)
        mode=100644
        if [[ -n ${executable["$path"]:-} ]]; then mode=100755; fi
        printf '%s %s\t%s\0' "$mode" "$blob" "$path"
      done < "$MUTATIONS/additions"
    } > "$MUTATIONS/index-info"
    git --git-dir="$ORIGIN" update-index -z --index-info < "$MUTATIONS/index-info"
    tree=$(git --git-dir="$ORIGIN" write-tree)
    sha=$(jq -r .variables.input.message.headline "$payload" | git --git-dir="$ORIGIN" commit-tree "$tree" -p "$parent")
    git --git-dir="$ORIGIN" update-ref "$ref" "$sha" "$parent"
    printf '%s\n' "$sha" > "$MUTATIONS/$number.oid"
    if [[ ${MOCK_TREE_MISMATCH:-0} == 1 ]]; then
      tree=$(git --git-dir="$ORIGIN" rev-parse --verify 'refs/heads/main^{tree}')
      changed=$(git --git-dir="$ORIGIN" commit-tree "$tree" -p "$sha" -m 'Change published tree')
      git --git-dir="$ORIGIN" update-ref "$ref" "$changed" "$sha"
    fi
    jq -n --arg sha "$sha" '{data: {createCommitOnBranch: {commit: {oid: $sha}}}}'
    ;;
  'api --method')
    case "$3 $4" in
      'GET repos/fixture/trailcam/pulls') printf '%s' "${MOCK_OPEN_PR:-}" ;;
      'GET repos/fixture/trailcam/issues')
        [[ $5 == --paginate && $6 == -f && $7 == state=open ]]
        printf '%s\n' "${MOCK_ISSUES:-[]}"
        ;;
      'GET repos/fixture/trailcam/commits/'*)
        sha=${4##*/}
        git --git-dir="$ORIGIN" cat-file -e "$sha^{commit}"
        if [[ ${MOCK_UNSIGNED:-0} == 1 && $sha == "$(< "$MUTATIONS/1.oid")" ]]; then
          printf '{"commit":{"verification":{"verified":false,"reason":"unsigned"}}}\n'
        else
          printf '{"commit":{"verification":{"verified":true,"reason":"valid"}}}\n'
        fi
        ;;
      'POST repos/fixture/trailcam/git/refs')
        payload=$(cat)
        printf '%s\n' "$payload" > "$REF_PAYLOAD"
        git --git-dir="$ORIGIN" update-ref "$(jq -r .ref <<< "$payload")" "$(jq -r .sha <<< "$payload")" ''
        ;;
      'POST repos/fixture/trailcam/issues/42/labels')
        [[ -f $LABEL ]]
        jq -er '.labels[]' > "$ISSUE_LABEL"
        ;;
      *) exit 64 ;;
    esac
    ;;
  'issue create'|'issue comment')
    action=$2
    while (( $# )); do
      case "$1" in
        --title) printf '%s\n' "$2" > "$ISSUE_TITLE"; shift ;;
        --body) printf '%s\n' "$2" > "$ISSUE_BODY"; shift ;;
      esac
      shift
    done
    {
      if [[ $action == create ]]; then cat "$ISSUE_TITLE"; fi
      cat "$ISSUE_BODY"
    } >> "$ISSUE_LOG"
    if [[ $action == create ]]; then
      printf '%s\n' 'https://github.com/fixture/trailcam/issues/42'
    fi
    ;;
  'api --silent')
    [[ $3 == repos/fixture/trailcam/labels/upstream-sync && -f $LABEL ]]
    ;;
  'label create')
    [[ $5 == upstream-sync && ! -e $LABEL && ${MOCK_LABEL_FAIL:-0} != 1 ]]
    : > "$LABEL"
    ;;
  *) exit 64 ;;
esac
SHIM

cat > "$sandbox/bin/curl" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
printf '%q ' "$@" >> "$CURL_LOG"
printf '\n' >> "$CURL_LOG"
url=
out=
while (( $# )); do
  case "$1" in
    --output) out=$2; shift ;;
    --header) [[ $2 == @- && -z $(cat) ]]; shift ;;
    https://*) url=$1 ;;
    --fail|--silent|--show-error|--location) ;;
    *) exit 64 ;;
  esac
  shift
done
case "$url" in
  https://api.github.com/repos/oven-sh/bun/releases/tags/bun-v1.4.5)
    digest=$(sha256sum "$BUN_ZIP")
    jq -n --arg digest "sha256:${MOCK_DIGEST:-${digest%% *}}" '{assets: [{name: "bun-linux-x64.zip", digest: $digest}]}' > "$out"
    ;;
  https://github.com/oven-sh/bun/releases/download/bun-v1.4.5/bun-linux-x64.zip) cp -- "$BUN_ZIP" "$out" ;;
  *) exit 64 ;;
esac
SHIM
chmod +x "$sandbox/bin/gh" "$sandbox/bin/curl"

fixture() {
  local path=$1
  mkdir -p "$path"
  export UPSTREAM_URL=$path/upstream ORIGIN=$path/origin.git
  export GH_LOG=$path/gh.log CURL_LOG=$path/curl.log BUN_LOG=$path/bun.log
  export BUN_ZIP=$path/bun.zip MUTATIONS=$path/mutations REF_PAYLOAD=$path/ref.json
  export ISSUE_TITLE=$path/issue.title ISSUE_BODY=$path/issue.body ISSUE_LOG=$path/issues
  export LABEL=$path/label ISSUE_LABEL=$path/issue.label
  mkdir "$MUTATIONS"
  result=$path/result
  git init -q -b main "$UPSTREAM_URL"
  mkdir -p "$UPSTREAM_URL/.github/workflows" "$UPSTREAM_URL/vendor"
  printf 'upstream workflow\n' > "$UPSTREAM_URL/.github/workflows/ci.yml"
  printf 'root license\n' > "$UPSTREAM_URL/LICENSE"
  printf 'vendored license\n' > "$UPSTREAM_URL/vendor/LICENSE-extra"
  printf 'base\n' > "$UPSTREAM_URL/shared"
  printf '{"scripts":{"ci:test:smoke":"smoke"}}\n' > "$UPSTREAM_URL/package.json"
  git -C "$UPSTREAM_URL" add .
  git -C "$UPSTREAM_URL" commit -qm 'Upstream root'
  seed=$(git -C "$UPSTREAM_URL" rev-parse HEAD)

  git clone -q --no-tags "$UPSTREAM_URL" "$path/fork"
  cd -- "$path/fork"
  git rm -q .github/workflows/ci.yml
  mkdir -p .github/workflows
  printf 'Trailcam workflow\n' > .github/workflows/trailcam.yml
  printf 'Trailcam notice\n' > NOTICE.md
  printf 'fork-only content\n' > fork
  git add .
  git commit -qm 'Make a fork'
  git clone -q --bare --no-tags . "$ORIGIN"
  git remote set-url origin "$ORIGIN"
  : > "$GH_LOG"
  : > "$CURL_LOG"
}

upstream_file() {
  printf '%s\n' "$2" > "$UPSTREAM_URL/$1"
  git -C "$UPSTREAM_URL" add -- "$1"
  git -C "$UPSTREAM_URL" commit -qm "Update $1"
}

upstream_tag() { git -C "$UPSTREAM_URL" tag "$@"; }

cache_refs() {
  git fetch -q --no-tags origin +refs/heads/main:refs/remotes/origin/main
  git fetch -q --no-tags "$UPSTREAM_URL" '+refs/tags/*:refs/upstream-tags/*'
}

record_marker() {
  mkdir -p .trailcam
  jq -n --arg tag "$1" --arg commit "$2" '{tag: $tag, commit: $commit}' > .trailcam/upstream.json
  git add .trailcam/upstream.json
}

run() {
  local expected=$1 actual=0
  shift
  "$@" > "$result" 2>&1 || actual=$?
  if [[ $actual != "$expected" ]]; then
    printf 'Expected exit %s, got %s\n' "$expected" "$actual" >&2
    return 1
  fi
}

dry_tree() { awk '$1 == "DRY_RUN:" && $2 == "tree" {sub(/;$/, "", $3); print $3}' "$result"; }

newest_tag() {
  upstream_tag v19.4.9
  upstream_file update newest
  upstream_tag -a v19.4.10 -m 'Annotated release'
  upstream_tag v999.0.0-rc.1
  upstream_tag nightly
  git tag v19.4.10 HEAD
  cache_refs
  run 0 env DRY_RUN=1 "$sync"
  grep -q 'Upstream release: v19\.4\.10 ' "$result"
  [[ $(git rev-parse refs/tags/v19.4.10) == "$(git rev-parse HEAD)" ]]
  [[ $(git rev-parse 'refs/upstream-tags/v19.4.10^{commit}') == "$(git -C "$UPSTREAM_URL" rev-parse HEAD)" ]]
  [[ -z $(git tag --list v19.4.9) ]]
}

explicit_tag() {
  upstream_file update old
  upstream_tag v1.0.0
  upstream_file update new
  upstream_tag v2.0.0
  cache_refs
  run 0 env DRY_RUN=1 "$sync" v1.0.0
  [[ $(git show "$(dry_tree):update") == old ]]
}

invalid_tag() {
  run 2 env UPSTREAM_URL=/nonexistent "$sync" 'v1.2.3-rc.1'
  grep -q 'Usage:' "$result"
  run 2 env UPSTREAM_URL=/nonexistent "$sync" 'v1.02.3'
  [[ ! -s $GH_LOG && -z $(git for-each-ref refs/upstream-tags/) ]]
}

marker_base() {
  upstream_file shared previous
  local recorded
  recorded=$(git -C "$UPSTREAM_URL" rev-parse HEAD)
  upstream_tag v1.0.0
  printf 'previous\n' > shared
  git add shared
  record_marker v1.0.0 "$recorded"
  git commit -qm 'Squash the previous release'
  git push -q origin main
  upstream_file shared newest
  upstream_tag v2.0.0
  cache_refs
  [[ $(git merge-base HEAD "$recorded") == "$seed" ]]
  run 0 env DRY_RUN=1 "$sync"
  grep -Fqx "Merge base: $recorded" "$result"
  [[ $(git show "$(dry_tree):shared") == newest ]]
  git show "$(dry_tree):.trailcam/upstream.json" |
    jq -e --arg commit "$(git -C "$UPSTREAM_URL" rev-parse HEAD)" '.tag == "v2.0.0" and .commit == $commit' >/dev/null
}

first_sync_up_to_date() {
  upstream_tag v1.0.0
  run 0 "$sync"
  grep -Fxq 'up to date' "$result"
  [[ ! -s $GH_LOG ]]
}

recorded_up_to_date() {
  upstream_file update already-synced
  upstream_tag v1.0.0
  record_marker v1.0.0 "$(git -C "$UPSTREAM_URL" rev-parse HEAD)"
  git commit -qm 'Record an upstream release without its ancestry'
  git push -q origin main
  run 0 "$sync"
  grep -Fxq 'up to date' "$result"
  run 1 "$sync" v1.0.0
  grep -Fq 'must be newer' "$result"
  [[ ! -s $GH_LOG ]]
}

monotonic_tags() {
  record_marker v1.10.0 "$seed"
  git commit -qm 'Record v1.10.0'
  git push -q origin main
  upstream_tag v1.9.99
  run 1 "$sync"
  grep -Fq 'v1.9.99 must be newer than recorded tag v1.10.0' "$result"
  run 1 "$sync" v1.9.99
  grep -Fq 'must be newer' "$result"
  upstream_file update retagged
  upstream_tag v1.10.0
  run 1 "$sync"
  grep -Fq 'v1.10.0 must be newer' "$result"
  [[ ! -s $GH_LOG && ! -s $CURL_LOG ]]
  upstream_tag v1.10.1
  cache_refs
  run 0 env DRY_RUN=1 "$sync" v1.10.1
  git show "$(dry_tree):.trailcam/upstream.json" | jq -e '.tag == "v1.10.1"' >/dev/null
}

invalid_marker_tag() {
  record_marker v2.03.4 "$seed"
  git commit -qm 'Record an invalid tag'
  git push -q origin main
  upstream_tag v1.0.0
  run 1 "$sync"
  grep -Fq 'Invalid upstream tag' "$result"
  [[ ! -s $GH_LOG && ! -s $CURL_LOG ]]
}

clean_tree_dry_run() {
  upstream_file .github/workflows/added.yml 'Must not land'
  upstream_file shared merged
  upstream_tag v1.0.0
  local refs tree
  cache_refs
  refs=$(git --git-dir="$ORIGIN" show-ref)
  git remote set-url origin https://invalid.example/trailcam
  run 0 env DRY_RUN=1 SKIP_BUILD=0 UPSTREAM_URL=https://invalid.example/upstream "$sync"
  grep -Fqx "Merge base: $seed" "$result"
  tree=$(dry_tree)
  [[ $(git rev-parse "$tree:.github/workflows") == "$(git rev-parse HEAD:.github/workflows)" ]]
  [[ $(git show "$tree:shared") == merged && $(git show "$tree:fork") == 'fork-only content' ]]
  git show "$tree:.trailcam/upstream.json" |
    jq -e --arg commit "$(git -C "$UPSTREAM_URL" rev-parse HEAD)" '.tag == "v1.0.0" and .commit == $commit' >/dev/null
  [[ $(git --git-dir="$ORIGIN" show-ref) == "$refs" && ! -s $GH_LOG && ! -s $CURL_LOG ]]
  [[ -z $(git status --porcelain) ]]
}

conflict_issue() {
  upstream_file shared upstream
  git rm -q shared
  git commit -qm 'Remove shared file in the fork'
  git push -q origin main
  upstream_tag v1.0.0
  run 1 "$sync"
  grep -Fqx 'Upstream sync conflict: v1.0.0' "$ISSUE_TITLE"
  grep -Fqx '    shared' "$ISSUE_BODY"
  run 1 env MOCK_ISSUES='[{"title":"Upstream sync conflict: v1.0.0 (other)","number":11},{"title":"Upstream sync conflict: v1.0.0","number":42}]' "$sync"
  grep -Eq '^issue comment --repo fixture/trailcam 42 ' "$GH_LOG"
  : > "$GH_LOG"
  run 1 env DRY_RUN=1 "$sync"
  [[ ! -s $GH_LOG && -z $(git --git-dir="$ORIGIN" for-each-ref refs/heads/sync/) ]]
}

license_issue() {
  upstream_file update upstream
  upstream_tag v1.0.0
  git rm -q vendor/LICENSE-extra NOTICE.md
  git commit -qm 'Remove upstream license and required fork notice'
  git push -q origin main
  run 1 "$sync"
  grep -Fqx 'Upstream sync license check: v1.0.0' "$ISSUE_TITLE"
  grep -Fxq 'Missing regular file: NOTICE.md' "$ISSUE_BODY"
  grep -Fxq 'Upstream license or notice removed or changed: vendor/LICENSE-extra' "$ISSUE_BODY"
}

bun_fixture() {
  local asset=${BUN_ZIP%.zip}/bun-linux-x64
  mkdir -p "$asset"
  cat > "$asset/bun" <<'SHIM'
#!/usr/bin/env bash
set -euo pipefail
[[ -z ${GH_TOKEN:-} && -z ${GITHUB_OUTPUT:-} ]]
if git symbolic-ref -q HEAD; then exit 65; fi
case "$*" in
  '--version') printf '1.4.5\n' ;;
  'install --frozen-lockfile'|'run ci:test:smoke'|'run ci:test:ts:native') printf '%s\n' "$*" >> "$BUN_LOG" ;;
  'run build:native')
    printf 'native %s %s\n' "$OMP_NATIVE_BUILD_BACKEND" "$OMP_NATIVE_CARGO_PROFILE" >> "$BUN_LOG"
    if [[ ${MOCK_BUILD_FAIL:-0} == 1 ]]; then
      for (( i=1; i<=120; i++ )); do printf 'build-line-%03d\n' "$i"; done
      exit 3
    fi
    ;;
  *) exit 64 ;;
esac
SHIM
  chmod +x "$asset/bun"
  (cd -- "${BUN_ZIP%.zip}" && zip -q "$BUN_ZIP" bun-linux-x64/bun)
  upstream_file update build
  upstream_tag v1.0.0
}

build_verified_smoke() {
  bun_fixture
  run 0 env SKIP_BUILD=0 GH_TOKEN=fixture SYNC_PHASE=validate GITHUB_OUTPUT="$BUN_LOG.outputs" "$sync"
  diff -u <(printf '%s\n' 'install --frozen-lockfile' 'native cargo ci' 'run ci:test:smoke') "$BUN_LOG"
  grep -Fxq 'build_check=passed' "$BUN_LOG.outputs"
  [[ ! -s $GH_LOG ]]
}

build_fallback() {
  bun_fixture
  upstream_file package.json '{"scripts":{"ci:test:ts:native":"native"}}'
  upstream_tag v1.1.0
  run 0 env SKIP_BUILD=0 SYNC_PHASE=validate GITHUB_OUTPUT="$BUN_LOG.outputs" "$sync"
  grep -Fxq 'run ci:test:ts:native' "$BUN_LOG"
  ! grep -Fxq 'run ci:test:smoke' "$BUN_LOG"
}

build_bad_checksum() {
  bun_fixture
  run 1 env SKIP_BUILD=0 MOCK_DIGEST="$(printf '%064d' 0)" "$sync"
  grep -Fxq 'Upstream sync build failed: v1.0.0' "$ISSUE_TITLE"
  grep -Fq 'bun-linux-x64.zip: FAILED' "$ISSUE_BODY"
  [[ ! -e $BUN_LOG ]]
}

validate_then_report_build_failure() {
  bun_fixture
  local outputs=$BUN_LOG.outputs
  run 1 env SKIP_BUILD=0 MOCK_BUILD_FAIL=1 SYNC_PHASE=validate GITHUB_OUTPUT="$outputs" "$sync"
  [[ ! -s $GH_LOG ]]
  run 1 env SYNC_PHASE=publish SYNC_EXPECT_MAIN="$(git rev-parse HEAD)" \
    SYNC_EXPECT_UPSTREAM="$(git -C "$UPSTREAM_URL" rev-parse HEAD)" \
    SYNC_BUILD_FAILURE="$(cut -d= -f2- < <(grep '^build_failure=' "$outputs"))" "$sync" v1.0.0
  grep -Fxq 'Upstream sync build failed: v1.0.0' "$ISSUE_TITLE"
  diff -u <(printf '    build-line-%s\n' {021..120}) "$ISSUE_BODY"
}

publish_payload() {
  local main upstream outputs tree ref path=$'quoted "name"\n.bin'
  upstream_file update merged
  printf '\000\377\012' > "$UPSTREAM_URL/$path"
  git -C "$UPSTREAM_URL" add -- "$path"
  git -C "$UPSTREAM_URL" rm -q shared
  git -C "$UPSTREAM_URL" commit -qm 'Add binary and delete shared'
  bun_fixture
  main=$(git rev-parse HEAD)
  upstream=$(git -C "$UPSTREAM_URL" rev-parse HEAD)
  outputs=$BUN_LOG.outputs
  run 0 env SKIP_BUILD=0 SYNC_PHASE=validate GITHUB_OUTPUT="$outputs" "$sync"
  [[ ! -s $GH_LOG ]]
  tree=$(awk -F= '$1 == "tree" {print $2}' "$outputs")
  run 0 env SYNC_PHASE=publish SYNC_EXPECT_MAIN="$main" SYNC_EXPECT_UPSTREAM="$upstream" SYNC_EXPECT_TREE="$tree" \
    GITHUB_RUN_ID=1234 GITHUB_OUTPUT="$outputs.publish" \
    SYNC_EXPECT_BUILD_CHECK="$(cut -d= -f2- < <(grep '^build_check=' "$outputs"))" "$sync" v1.0.0
  ref=refs/heads/sync/v1.0.0
  jq -e --arg ref "$ref" --arg main "$main" '.ref == $ref and .sha == $main' "$REF_PAYLOAD" >/dev/null
  [[ $(git --git-dir="$ORIGIN" show -s --format='%T %P %s' "$ref") == "$tree $main Sync to upstream v1.0.0" ]]
  [[ $(git --git-dir="$ORIGIN" rev-parse refs/heads/main) == "$main" ]]
  git --git-dir="$ORIGIN" show "$ref:$path" | cmp - "$UPSTREAM_URL/$path"
  if git --git-dir="$ORIGIN" cat-file -e "$ref:shared" 2>/dev/null; then return 1; fi
  grep -Fxq 'Sync ready: v1.0.0' "$ISSUE_TITLE"
  grep -Fxq 'Branch: `sync/v1.0.0`' "$ISSUE_BODY"
  grep -Fxq 'Upstream tag: `v1.0.0`' "$ISSUE_BODY"
  grep -Fxq "Upstream commit: \`$upstream\`" "$ISSUE_BODY"
  local head
  head=$(git --git-dir="$ORIGIN" rev-parse "$ref")
  grep -Fxq 'Workflow run: https://github.com/fixture/trailcam/actions/runs/1234' "$ISSUE_BODY"
  grep -Fxq "Fork head: \`$head\`" "$ISSUE_BODY"
  grep -Fxq "Validated tree: \`$tree\`" "$ISSUE_BODY"
  diff -u <(printf 'issue=42\nhead=%s\ntree=%s\n' "$head" "$tree") "$outputs.publish"
  if grep -Fq '/compare/' "$ISSUE_BODY"; then return 1; fi
  grep -Fxq -- '- Merge: clean' "$ISSUE_BODY"
  grep -Fxq -- '- License and notice: passed' "$ISSUE_BODY"
  grep -Fxq -- '- Build: passed' "$ISSUE_BODY"
  grep -Fxq -- '- Published tree: matches validation' "$ISSUE_BODY"
  grep -Fxq -- '- Commit signatures: verified' "$ISSUE_BODY"
  grep -Fxq 'A maintainer opens the PR from this branch.' "$ISSUE_BODY"
  grep -Fxq 'upstream-sync' "$ISSUE_LABEL"
  if grep -q '^pr ' "$GH_LOG"; then return 1; fi
}

ready_compare() {
  record_marker v0.9.0 "$seed"
  git commit -qm 'Record the previous release'
  git push -q origin main
  # Use main's marker, not the one in the current checkout.
  record_marker v0.8.0 "$seed"
  bun_fixture
  : > "$LABEL"
  run 0 env SKIP_BUILD=0 \
    MOCK_ISSUES='[{"title":"Sync ready: v1.0.0 draft","number":11},{"title":"Sync ready: v1.0.0","number":12,"pull_request":{}}]' "$sync"
  grep -Fxq 'Sync ready: v1.0.0' "$ISSUE_TITLE"
  grep -Fxq 'Compare: https://github.com/can1357/oh-my-pi/compare/v0.9.0...v1.0.0' "$ISSUE_BODY"
  grep -Fxq -- '- Build: passed' "$ISSUE_BODY"
  grep -Fxq 'upstream-sync' "$ISSUE_LABEL"
  if grep -q '^label create ' "$GH_LOG"; then return 1; fi
}

ready_label_failure() {
  upstream_file update upstream
  upstream_tag v1.0.0
  run 0 env MOCK_LABEL_FAIL=1 "$sync"
  grep -Fxq 'Sync ready: v1.0.0' "$ISSUE_TITLE"
  [[ ! -e $LABEL && ! -e $ISSUE_LABEL ]]
}

chunked_commits() {
  local main head oid i path
  local -a sizes=(500 2 2)
  main=$(git rev-parse HEAD)
  mkdir "$UPSTREAM_URL/bulk"
  for i in {001..501}; do printf 'small\n' > "$UPSTREAM_URL/bulk/$i"; done
  truncate -s 8000000 "$UPSTREAM_URL/large-a" "$UPSTREAM_URL/large-b"
  git -C "$UPSTREAM_URL" add .
  git -C "$UPSTREAM_URL" commit -qm 'Add many files and two large blobs'
  upstream_tag v1.0.0
  run 0 "$sync"
  [[ $(find "$MUTATIONS" -name '*.json' | wc -l) == 3 ]]
  head=$main
  for i in {1..3}; do
    path=$MUTATIONS/$i.json
    (( $(wc -c < "$path") < 20000000 ))
    oid=$(< "$MUTATIONS/$i.oid")
    [[ $(git --git-dir="$ORIGIN" show -s --format='%P %s' "$oid") == "$head Sync to upstream v1.0.0 ($i/3)" ]]
    jq -e --arg head "$head" --argjson count "${sizes[i-1]}" \
      --argjson last "$((i == 3))" '.variables.input |
        .expectedHeadOid == $head and (.fileChanges.additions | length == $count) and
        ([.fileChanges.additions[] | select(.path == ".trailcam/upstream.json")] | length == $last)' "$path" >/dev/null
    grep -Fqx "api --method GET repos/fixture/trailcam/commits/$oid " "$GH_LOG"
    head=$oid
  done
  [[ $(git --git-dir="$ORIGIN" rev-parse refs/heads/sync/v1.0.0) == "$head" ]]
  git --git-dir="$ORIGIN" show "$head:.trailcam/upstream.json" |
    jq -e --arg commit "$(git -C "$UPSTREAM_URL" rev-parse HEAD)" '.tag == "v1.0.0" and .commit == $commit' >/dev/null
}

manual_modes() {
  git -C "$UPSTREAM_URL" update-index --chmod=+x shared
  ln -s shared "$UPSTREAM_URL/link"
  git -C "$UPSTREAM_URL" add link
  git -C "$UPSTREAM_URL" update-index --add --cacheinfo "160000,$seed,submodule"
  git -C "$UPSTREAM_URL" commit -qm 'Change executable bit and add special entries'
  upstream_tag v1.0.0
  run 1 "$sync"
  grep -Fxq 'Upstream sync needs manual mode change: v1.0.0' "$ISSUE_LOG"
  grep -Fxq '    shared (100644 -> 100755)' "$ISSUE_LOG"
  grep -Fxq '    link (000000 -> 120000)' "$ISSUE_LOG"
  grep -Fxq '    submodule (000000 -> 160000)' "$ISSUE_LOG"
  grep -Fxq 'Branch: `sync/v1.0.0`' "$ISSUE_LOG"
  if grep -Eq '^(Sync ready:|pr )' "$ISSUE_LOG" "$GH_LOG"; then return 1; fi
}

tree_mismatch() {
  upstream_file update upstream
  upstream_tag v1.0.0
  run 1 env MOCK_TREE_MISMATCH=1 "$sync"
  local published validated
  published=$(git --git-dir="$ORIGIN" rev-parse 'refs/heads/sync/v1.0.0^{tree}')
  validated=$(git --git-dir="$ORIGIN" rev-parse "$(< "$MUTATIONS/1.oid")^{tree}")
  [[ $published != "$validated" ]]
  grep -Fxq 'Upstream sync tree mismatch: v1.0.0' "$ISSUE_TITLE"
  grep -Fxq 'Branch: `sync/v1.0.0`' "$ISSUE_BODY"
  grep -Fq "Published tree \`$published\` does not match validated tree \`$validated\`" "$ISSUE_BODY"
  if grep -Eq '^(Sync ready:|pr )' "$ISSUE_LOG" "$GH_LOG"; then return 1; fi
}

reject_unvalidated_tree() {
  upstream_file update changed
  upstream_tag v1.0.0
  run 1 env SYNC_PHASE=publish SYNC_EXPECT_MAIN="$(git rev-parse HEAD)" \
    SYNC_EXPECT_UPSTREAM="$(git -C "$UPSTREAM_URL" rev-parse HEAD)" SYNC_EXPECT_TREE="$seed" "$sync" v1.0.0
  grep -Fq 'Merged tree did not pass validation' "$result"
  [[ ! -e $REF_PAYLOAD && -z $(git --git-dir="$ORIGIN" for-each-ref refs/heads/sync/) ]]
}

unsigned_commit() {
  git -C "$UPSTREAM_URL" rm -q shared
  mkdir "$UPSTREAM_URL/shared"
  printf 'replacement\n' > "$UPSTREAM_URL/shared/file"
  git -C "$UPSTREAM_URL" add shared
  git -C "$UPSTREAM_URL" commit -qm 'Replace a file with a directory'
  upstream_tag v1.0.0
  run 1 env MOCK_UNSIGNED=1 "$sync"
  local first second
  first=$(< "$MUTATIONS/1.oid")
  second=$(< "$MUTATIONS/2.oid")
  grep -Fqx "api --method GET repos/fixture/trailcam/commits/$first " "$GH_LOG"
  grep -Fqx "api --method GET repos/fixture/trailcam/commits/$second " "$GH_LOG"
  grep -Fxq 'Upstream sync signature verification failed: v1.0.0' "$ISSUE_TITLE"
  grep -Fxq 'Branch: `sync/v1.0.0`' "$ISSUE_BODY"
  grep -Fxq -- "- \`$first\`: unsigned" "$ISSUE_BODY"
  if grep -Fq "$second" "$ISSUE_BODY"; then return 1; fi
  if grep -Eq '^(Sync ready:|pr )' "$ISSUE_LOG" "$GH_LOG"; then return 1; fi
}

open_pr() {
  upstream_file update upstream
  upstream_tag v1.0.0
  run 0 env MOCK_OPEN_PR=42 "$sync"
  grep -Fq 'Sync PR #42 is already open' "$result"
  [[ $(wc -l < "$GH_LOG") == 1 && ! -e $REF_PAYLOAD && ! -s $CURL_LOG ]]
}

open_ready_issue() {
  upstream_file update upstream
  upstream_tag v1.0.0
  run 0 env MOCK_ISSUES=$'[{"title":"Sync ready: v1.0.0 draft","number":11}]\n[{"title":"Sync ready: v1.0.0","number":42}]' "$sync"
  grep -Fq 'Sync ready issue #42 is already open' "$result"
  [[ ! -e $REF_PAYLOAD && ! -e $ISSUE_LOG && ! -e $LABEL && ! -s $CURL_LOG ]]
}

count=0
for name in newest_tag explicit_tag invalid_tag marker_base first_sync_up_to_date recorded_up_to_date \
  monotonic_tags invalid_marker_tag \
  clean_tree_dry_run conflict_issue license_issue build_verified_smoke build_fallback build_bad_checksum \
  validate_then_report_build_failure publish_payload ready_compare ready_label_failure chunked_commits \
  manual_modes tree_mismatch reject_unvalidated_tree unsigned_commit open_pr open_ready_issue; do
  (
    trap 'printf "FAIL %s\n" "$name" >&2; if [[ -f ${result:-} ]]; then cat "$result" >&2; fi' ERR
    fixture "$sandbox/$name"
    "$name"
  )
  count=$((count + 1))
  printf 'ok %s - %s\n' "$count" "$name"
done
printf '%s offline tests passed\n' "$count"
