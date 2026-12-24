#!/usr/bin/env bash
# ApacheBench, Siege and Tsung on loopback, in the Ubuntu 26.04 container prepared by install-classic.sh.
set -euo pipefail
dpkg-query -W apache2-utils siege tsung
"$MINIPERF_AB_PATH" -V
"$MINIPERF_SIEGE_PATH" --version
"$MINIPERF_TSUNG_PATH" -v
"$MINIPERF_VEGETA_PATH" -version
node scripts/ci/legs/run-files.mjs "$1"
