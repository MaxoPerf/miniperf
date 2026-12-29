#!/usr/bin/env bash
# Published commands must keep matching the CLI on every advertised platform. The build proves that it builds there.
set -euo pipefail
npm run build
node scripts/ci/docs-commands.mjs dist/cli.js
# Cancelled agent clients leave no process behind, and printed commands work when copied. On Linux the shards run these files.
if [ "$RUNNER_OS" != Linux ]; then
  node scripts/ci/legs/run-files.mjs test/journey-agent-tree.test.mjs
  node scripts/ci/legs/run-files.mjs test/printed-commands.test.mjs
fi
