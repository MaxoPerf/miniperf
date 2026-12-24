#!/usr/bin/env bash
# Locust control decisions, then native journey saturation, memory and event-loop delay.
set -euo pipefail
node scripts/ci/qualify-controls.mjs
# A hosted runner is a dedicated machine, so these numbers are not shared with other builds.
mkdir -p "$RUNNER_TEMP/reports/receipts"
node scripts/benchmark-journeys.mjs > "$RUNNER_TEMP/reports/receipts/journey-benchmark.json"
