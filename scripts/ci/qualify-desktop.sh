#!/usr/bin/env bash
# Run from the built checkout. Git Bash supplies the same packaging steps on Windows.
set -euo pipefail
root="$PWD"
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
node -e 'const assert = require("node:assert/strict"); assert.equal(process.platform, process.argv[1]); assert.equal(process.arch, process.argv[2])' "$1" "$2"
bash scripts/ci/qualify-desktop-bundle.sh "$work/bundled consumer"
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
npm install --ignore-scripts --no-audit --no-fund --save-exact 'mocha@11.1.0'
python -m venv functional-venv
python_bin=./functional-venv/bin/python
if [[ -f ./functional-venv/Scripts/python.exe ]]; then python_bin=./functional-venv/Scripts/python.exe; fi
"$python_bin" -m pip --disable-pip-version-check install 'pytest==8.3.4' 'pytest-xdist==3.6.1' 'execnet==2.1.1' 'robotframework==7.2.2'
node "$root/scripts/ci/desktop-functional.mjs" "$python_bin"
if [[ "$1" == win32 ]]; then
  "$python_bin" -m pip --disable-pip-version-check install 'selenium==4.37.0'
  node "$root/scripts/ci/windows-recorder.mjs" "$python_bin"
fi
