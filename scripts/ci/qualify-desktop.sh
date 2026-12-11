#!/usr/bin/env bash
# Run from the built checkout. Git Bash supplies the same packaging steps on Windows.
set -euo pipefail
root="$PWD"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node -e 'const assert = require("node:assert/strict"); assert.equal(process.platform, process.argv[1]); assert.equal(process.arch, process.argv[2])' "$1" "$2"
mkdir -p "$work/packs" "$work/desktop consumer"
npm pack --silent --ignore-scripts --pack-destination "$work/packs"
npm pack --silent --ignore-scripts --workspace @maxoperf/miniperf-sdk --pack-destination "$work/packs"
cd "$work/desktop consumer"
cat > package.json <<'JSON'
{
  "name": "desktop-consumer",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "cli-version": "miniperf --version",
    "scaffold": "miniperf-sdk scaffold desktop-plugin",
    "check-plugin": "miniperf-sdk check node_modules/desktop-plugin/index.js"
  }
}
JSON
npm install --ignore-scripts --no-audit --no-fund "$work"/packs/*.tgz
npm run cli-version
npm run scaffold
npm pack --silent --ignore-scripts ./desktop-plugin --pack-destination "$work/packs"
npm install --ignore-scripts --no-audit --no-fund "$work"/packs/desktop-plugin-*.tgz
npm run check-plugin
node "$root/scripts/ci/desktop-workloads.mjs"
