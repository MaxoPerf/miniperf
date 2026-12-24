#!/usr/bin/env bash
# Installs the release tarballs and exercises the native workloads: desktop.sh <platform> <arch>
set -euo pipefail
export MINIPERF_DESKTOP_K6_ARCHIVE="$RUNNER_TEMP/desktop-k6.zip"
bash scripts/ci/qualify-desktop.sh "$1" "$2"
# The workloads leave the k6 archive there. Restore and verify an offline package bundle with it.
export MINIPERF_NATIVE_K6_ARCHIVE="$MINIPERF_DESKTOP_K6_ARCHIVE"
node --test --test-reporter=./scripts/ci/require-all-tests.mjs --test-name-pattern="creates verified offline package bundle" test/offline-bundle.test.mjs
