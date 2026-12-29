#!/usr/bin/env bash
# Qualify historical Linux Phantom output without installing packages into the host.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/cache/cached.sh"
if [[ $(uname -s) != Linux || $(dpkg --print-architecture) != amd64 ]]; then
  echo 'Pinned Phantom qualification requires Linux amd64.' >&2
  exit 1
fi
: "${1:?expected an archive cache directory}" "${2:?expected a fresh receipt directory}"
mkdir -p "$1"
cache=$(cd "$1" && pwd)
mkdir "$2"
receipt=$(cd "$2" && pwd)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
source_url=https://ppa.launchpadcontent.net/yandex-load/main/ubuntu/pool/main/p/phantom
version='0.14.0~pre65load5nmu'
acquire() {
  local url="$1" name="$2" sha="$3"
  if [[ ! -f "$cache/$name" ]]; then
    curl --fail --location --retry 5 --retry-all-errors --connect-timeout 15 --max-time 120 "$(cached "$url")" -o "$scratch/$name"
    (cd "$scratch" && printf '%s  %s\n' "$sha" "$name" | sha256sum --check)
    mv "$scratch/$name" "$cache/$name"
  fi
  (cd "$cache" && printf '%s  %s\n' "$sha" "$name" | sha256sum --check)
  printf '%s\t%s\t%s\n' "$sha" "$name" "$url" >> "$receipt/provenance.tsv"
}
acquire "$source_url/phantom_${version}_amd64.deb" "phantom_${version}_amd64.deb" 1e33c8fa9d461169afd039fffd841c89e47b713aaeb276a32a333a3f36a0acfe
export MINIPERF_TEST_PHANTOM_ROOT="$scratch/root"
dpkg-deb -x "$cache/phantom_${version}_amd64.deb" "$MINIPERF_TEST_PHANTOM_ROOT"
sha256sum examples/engines/phantom/loopback.conf > "$receipt/workload.sha256"
git rev-parse HEAD > "$receipt/candidate-commit"
node --test --test-reporter=./scripts/ci/require-all-tests.mjs test/phantom-replay.test.mjs | tee "$receipt/native.tap"
test "$(grep -c '^# phantom-receipt ' "$receipt/native.tap")" = 1
