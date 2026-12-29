#!/usr/bin/env bash
# Builds the standalone image, checks it, and checks that a changed SDK is rejected.
set -euo pipefail
test "$(npm --version)" = 10.9.4
npm run pack:cli
docker build ${CI_CACHE_LOCAL:+--network host --build-arg NPM_REGISTRY=$CI_CACHE_LOCAL/registry.npmjs.org/} --tag miniperf-ci:standalone .
mkdir -p "$RUNNER_TEMP/reports/receipts"
python3 scripts/ci/qualify-standalone.py miniperf-ci:standalone > "$RUNNER_TEMP/reports/receipts/standalone.json"

echo "Reject installed SDK drift even with intact locks"
docker build --network=none --tag miniperf-ci:changed - <<'EOF'
FROM miniperf-ci:standalone
USER root
RUN echo changed >> /opt/runtime/node_modules/@maxoperf/miniperf/node_modules/@maxoperf/miniperf-sdk/README.md
USER node
EOF
drift="$RUNNER_TEMP/drift.log"
if python3 scripts/ci/qualify-standalone.py miniperf-ci:changed 2> "$drift"; then
  echo "Unexpected acceptance of modified SDK"
  exit 1
fi
grep -F 'SDK differs at README.md' "$drift" || { cat "$drift"; exit 1; }
