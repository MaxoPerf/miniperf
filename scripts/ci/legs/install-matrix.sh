#!/usr/bin/env bash
# Runs the install matrix rows of this machine (MINIPERF_INSTALL_CHANGED) with the packed package, then the install test files
# that the change affects: install-matrix.sh <system> <leg>
# Every row starts from a machine with only Node.js, installs what its executor needs, runs a real test, then runs it again offline.
set -euo pipefail
system="$1" leg="${2:-}"
status=0
: "${MINIPERF_INSTALL_CHANGED:?the plan names what changed}"
packages="$RUNNER_TEMP/install-matrix-packages"
rm -rf "$packages"; mkdir -p "$packages"
(cd packages/sdk && npm pack --ignore-scripts --pack-destination "$packages" > /dev/null)
npm pack --ignore-scripts --pack-destination "$packages" > /dev/null
echo "Install matrix for $system, changed: $MINIPERF_INSTALL_CHANGED"
export MINIPERF_INSTALL_PACKAGES="$packages" MINIPERF_INSTALL_TMP="$RUNNER_TEMP"
node --test --test-concurrency=1 --test-timeout=1500000 --test-reporter=./scripts/ci/require-all-tests.mjs test/install-matrix.test.mjs || status=1
[ -z "$leg" ] || node scripts/ci/legs/run-files.mjs "$leg" || status=1
exit $status
