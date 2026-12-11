#!/usr/bin/env bash
# Qualify historical Linux Phantom output without installing packages into the host.
set -euo pipefail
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
    curl --fail --location --retry 3 --connect-timeout 15 --max-time 120 "$url" -o "$scratch/$name"
    (cd "$scratch" && printf '%s  %s\n' "$sha" "$name" | sha256sum --check)
    mv "$scratch/$name" "$cache/$name"
  fi
  (cd "$cache" && printf '%s  %s\n' "$sha" "$name" | sha256sum --check)
  printf '%s\t%s\t%s\n' "$sha" "$name" "$url" >> "$receipt/provenance.tsv"
}
acquire "$source_url/phantom_${version}_amd64.deb" "phantom_${version}_amd64.deb" 1e33c8fa9d461169afd039fffd841c89e47b713aaeb276a32a333a3f36a0acfe
acquire "$source_url/phantom-ssl_${version}_amd64.deb" "phantom-ssl_${version}_amd64.deb" f09d6c2beea359d1bf1e64cdfdacc52d16785c5d0222b3a67c58b5ec21747984
ssl='libssl1.1_1.1.1f-1ubuntu2.24_amd64.deb'
acquire "https://archive.ubuntu.com/ubuntu/pool/main/o/openssl/$ssl" "$ssl" 7cf39d70a639017d1dd7c8d36daa2258063608688e449fddf40ffdd46f992a78
acquire https://raw.githubusercontent.com/Blazemeter/taurus/2fec18f9f9a1022a08a9fb836cbcb382086b0da8/bzt/resources/pbench.conf pbench.conf ce6fc7191509f4c8c20c8201ce775795a89fa462d5bdc7930173857b8f1c6f85
export MINIPERF_TEST_PHANTOM_ROOT="$scratch/root" MINIPERF_TEST_PHANTOM_TEMPLATE="$cache/pbench.conf"
for pkg in "phantom_${version}_amd64.deb" "phantom-ssl_${version}_amd64.deb" "$ssl"; do
  dpkg-deb -x "$cache/$pkg" "$MINIPERF_TEST_PHANTOM_ROOT"
done
git rev-parse HEAD > "$receipt/candidate-commit"
node --test --test-reporter=./scripts/ci/require-all-tests.mjs test/phantom-replay.test.mjs | tee "$receipt/native.tap"
test "$(grep -c '^# phantom-receipt ' "$receipt/native.tap")" = 1
