#!/usr/bin/env bash
# Downloads the native fixtures of the installation tests and installs Robot Framework in its own environment.
# It runs in its own step, because what it writes to GITHUB_ENV reaches later steps only.
set -euo pipefail
fixtures="$RUNNER_TEMP/install-fixtures"
mkdir -p "$fixtures" "$MINIPERF_CI_CACHE/jars"
cp -R "$MINIPERF_CI_CACHE/jars" "$fixtures/"
node scripts/ci/install-fixtures.mjs "$fixtures"
cp -R "$fixtures/jars" "$MINIPERF_CI_CACHE/"

python -m venv "$RUNNER_TEMP/robot"
bin=bin; exe=
if [ "$RUNNER_OS" = Windows ]; then bin=Scripts; exe=.exe; fi
"$RUNNER_TEMP/robot/$bin/pip$exe" install robotframework==7.5.1
echo "MINIPERF_TEST_ROBOT=$RUNNER_TEMP/robot/$bin/robot$exe" >> "$GITHUB_ENV"
echo "MINIPERF_TEST_ROBOT_PYTHON=$RUNNER_TEMP/robot/$bin/python$exe" >> "$GITHUB_ENV"
