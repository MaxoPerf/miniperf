#!/usr/bin/env bash
# Executes Phantom on loopback and verifies its saved HTTP results.
set -euo pipefail
bash scripts/ci/qualify-phantom.sh "$MINIPERF_CI_CACHE" "$RUNNER_TEMP/reports/receipts"
