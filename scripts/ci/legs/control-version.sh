#!/usr/bin/env bash
# Repeats the control proofs with a second version of one tool: control-version.sh <driver>
set -euo pipefail
# Ubuntu 24.04 blocks the user namespaces of Chrome's sandbox by default.
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
# The archive-only JMeter 5.6.2 tarball hangs from some runners. A cached download skips the network.
export TMPDIR="$RUNNER_TEMP" MINIPERF_CONTROL_DOWNLOADS="$MINIPERF_CI_CACHE"
node scripts/ci/control-versions.mjs "$1"
