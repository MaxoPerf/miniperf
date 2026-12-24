#!/usr/bin/env bash
# Drives the installed agent CLIs against a local model transport.
set -euo pipefail
# Pinned, so an upgrade that re-enables a native tool or rejects a flag is a reviewed change.
npm install --global @openai/codex@0.177.3 @anthropic-ai/claude-code@2.1.346
node scripts/ci/agent-provider.mjs dist/cli.js codex
node scripts/ci/agent-provider.mjs dist/cli.js claude
