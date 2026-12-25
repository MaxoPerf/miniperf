#!/usr/bin/env bash
# Downloads and starts every engine, runtime and library for real. Without the Chrome of the hosted machine, so that k6 has to get its own.
set -euo pipefail
[ ! -d /opt/google/chrome ] || sudo mv /opt/google/chrome /opt/google/chrome-hidden
node scripts/ci/legs/run-files.mjs engine-installs
