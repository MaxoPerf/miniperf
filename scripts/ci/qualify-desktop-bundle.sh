#!/usr/bin/env bash
# Run in a fresh directory outside the checkout. The single-package release
# must work without installing or fetching a separate SDK.
set -euo pipefail
root="$PWD"
mkdir -- "$1"
node --input-type=module -e 'import { packCli } from "./scripts/cli-archive.mjs"; await packCli(process.argv[1])' "$1"
cd "$1"
printf '%s\n' '@maxoperf:registry=http://127.0.0.1:9/' > .npmrc
cat > package.json <<'JSON'
{
  "name": "bundled-consumer",
  "version": "1.0.0",
  "private": true,
  "scripts": {
    "scaffold": "miniperf sdk scaffold bundled-plugin",
    "check-plugin": "miniperf sdk check node_modules/bundled-plugin/index.js"
  }
}
JSON
npm install --ignore-scripts --no-audit --no-fund --fetch-retries=0 ./maxoperf-miniperf-*.tgz
npm run scaffold
npm pack --silent --ignore-scripts ./bundled-plugin
npm install --ignore-scripts --no-audit --no-fund --fetch-retries=0 ./bundled-plugin-*.tgz
node "$root/scripts/ci/desktop-bundle.mjs" ./maxoperf-miniperf-*.tgz
npm run check-plugin
