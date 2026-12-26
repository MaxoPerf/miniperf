#!/usr/bin/env bash
# Runs the install matrix rows of this machine (MINIPERF_INSTALL_CHANGED) with the packed package, then the install test files
# that the change affects: install-matrix.sh <system> <leg>
# MINIPERF_INSTALL_PART (such as 2/3) splits that: part 1 runs the test files, the other parts share the rows.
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
  # Ubuntu and the package of Edge each bring a profile for the installed Edge. With two, neither applies (docs/native-tools.md).
  if [ -e /etc/apparmor.d/msedge ] && [ -e /etc/apparmor.d/microsoft-edge-stable ]; then
    sudo ln -s /etc/apparmor.d/msedge /etc/apparmor.d/disable/ && sudo apparmor_parser -R /etc/apparmor.d/msedge
  fi
fi
echo "Install matrix for $system, changed: $MINIPERF_INSTALL_CHANGED"
export MINIPERF_INSTALL_PACKAGES="$packages" MINIPERF_INSTALL_TMP="$RUNNER_TEMP"
part="${MINIPERF_INSTALL_PART:-}"
[ "${part%%/*}" = 1 ] || node --test --test-concurrency=1 --test-timeout=2100000 --test-reporter=./scripts/ci/require-all-tests.mjs test/install-matrix.test.mjs || status=1
[ -z "$leg" ] || { [ -n "$part" ] && [ "${part%%/*}" != 1 ]; } || node scripts/ci/legs/run-files.mjs "$leg" || status=1
exit $status
