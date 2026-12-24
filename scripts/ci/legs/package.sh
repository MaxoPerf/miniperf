#!/usr/bin/env bash
# Builds the release packages and checks them as a consumer would.
set -euo pipefail
node scripts/ci/check-plugin-root.mjs

echo "Compare bundled plugins with the pinned public source"
revision=$(cat scripts/runtime-plugins.rev)
[[ "$revision" =~ ^[0-9a-f]{40}$ ]]
dir="$RUNNER_TEMP/load-testing-plugins"
git init -q "$dir"
for i in 1 2 3; do
  git -C "$dir" fetch --depth 1 https://github.com/MaxoPerf/load-testing-plugins.git "$revision" && break
  [ "$i" -lt 3 ] || exit 1
  sleep 10
done
git -C "$dir" checkout --detach FETCH_HEAD
node scripts/runtime-plugins.mjs "$dir"

npm run pack:cli
node scripts/ci/release-inventory.mjs
echo "Check that the previous and current CLI read each other's projects"
bash scripts/ci/journey-peers.sh > "$RUNNER_TEMP/journey-peers.json"
node scripts/ci/qualify-npm.mjs
node scripts/ci/qualify-npm.mjs --scoped

echo "Verify published schema history"
BEFORE="${BEFORE:-}"
if [ -z "$BEFORE" ] || [ "$BEFORE" = "0000000000000000000000000000000000000000" ] || ! git cat-file -e "$BEFORE^{commit}" 2>/dev/null; then
  # New branch, tag or force-push: compare against where it forked from main, never the root commit.
  BEFORE="$(git merge-base HEAD origin/main)"
fi
# The first push to a repository whose main holds no schemas has no history to protect.
# Once main has any schema file the flag is not passed, so the gate stays strict.
FIRST=()
if [ -z "$(git ls-tree -r --name-only origin/main -- schemas)" ]; then FIRST=(--allow-unpublished); fi
node scripts/check-schemas.mjs --base "$BEFORE" "${FIRST[@]}"

echo "Check the test tiers"
node scripts/tier-gaps.mjs --check --base "$BEFORE"
