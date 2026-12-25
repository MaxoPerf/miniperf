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
if [ "$(cat /proc/sys/kernel/apparmor_restrict_unprivileged_userns 2>/dev/null)" = 1 ]; then
  # The profile that the documentation gives a user of this Ubuntu, for the caches of the rows. This proves the documented text.
  sed -n '/^abi </,/^}/p' docs/native-tools.md | sed 's#/home/\*/\.cache/#/**/#' | sudo tee /etc/apparmor.d/miniperf-browsers
  grep -q '^profile miniperf-browsers /\*\*/miniperf/tools/runtimes/' /etc/apparmor.d/miniperf-browsers
  sudo apparmor_parser -r /etc/apparmor.d/miniperf-browsers
fi
if [ "$system" = linux-x64 ] && [ -x /opt/microsoft/msedge/msedge ]; then # TEMPORARY: why the installed Edge exits
  ls -l /opt/microsoft/msedge/ | grep -i sandbox || true; cat /etc/apparmor.d/*edge* || true; sudo aa-status 2>/dev/null | grep -iE 'edge|chrome|miniperf' || true
  d="$(mktemp -d)"; env -i HOME="$d" TMPDIR="$d" PATH=/usr/bin:/bin timeout 40 /opt/microsoft/msedge/msedge --headless=new --disable-gpu --user-data-dir="$d/p" --dump-dom 'data:text/html,<p>edge' 2>&1 | tail -30 || true
  sudo dmesg 2>/dev/null | grep -iE 'apparmor.*(edge|userns)' | tail -5 || true
fi
echo "Install matrix for $system, changed: $MINIPERF_INSTALL_CHANGED"
export MINIPERF_INSTALL_PACKAGES="$packages" MINIPERF_INSTALL_TMP="$RUNNER_TEMP"
node --test --test-concurrency=1 --test-timeout=1500000 --test-reporter=./scripts/ci/require-all-tests.mjs test/install-matrix.test.mjs || status=1
[ -z "$leg" ] || node scripts/ci/legs/run-files.mjs "$leg" || status=1
exit $status
