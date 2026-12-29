#!/usr/bin/env bash
# Verifies the native ServerAgent distribution and exercises its protocol on loopback, without another network.
set -euo pipefail
source scripts/ci/cache/cached.sh
receipt="$RUNNER_TEMP/reports/receipts"
mkdir "$receipt"
archive="$RUNNER_TEMP/ServerAgent-2.2.3.zip"
curl --fail --location --retry 5 --retry-all-errors --connect-timeout 15 --max-time 120 \
  "$(cached https://github.com/undera/perfmon-agent/releases/download/2.2.3/ServerAgent-2.2.3.zip)" -o "$archive"
echo "d33278340982a783e3dc1c81f97250ed5c3d75d1a5c0d2395ad33474e8387dc6  $archive" | sha256sum --check
sha256sum "$archive" > "$receipt/distribution.sha256"
unzip -q "$archive" -d "$RUNNER_TEMP/serveragent"
git rev-parse HEAD > "$receipt/candidate-commit"
# sudo clears the environment, so everything the test needs is an argument.
# shellcheck disable=SC2016
sudo unshare --net bash -ceu '
  ip link set lo up
  exec setpriv --reuid "$1" --regid "$2" --clear-groups --no-new-privs \
    env HOME="$3" MINIPERF_TEST_SERVERAGENT_DIR="$4" MINIPERF_TEST_JAVA="$5" MINIPERF_TEST_REPORT="$7" MINIPERF_NO_SKIPS=1 \
    "$6" --test --test-reporter=./scripts/ci/require-all-tests.mjs test/service-server-agent.test.mjs
' bash "$(id -u)" "$(id -g)" "$HOME" "$RUNNER_TEMP/serveragent/ServerAgent-2.2.3" "$JAVA_HOME/bin/java" "$(command -v node)" "$MINIPERF_TEST_REPORT" \
  | tee "$receipt/native.tap"
test "$(grep -c '^# server-agent-receipt ' "$receipt/native.tap")" = 2
