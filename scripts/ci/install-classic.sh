#!/usr/bin/env bash
# Install qualification fixtures in the disposable Ubuntu 26.04 CI container.
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/cache/cached.sh"
: "${RUNNER_TEMP:?}" "${GITHUB_ENV:?}"
dir=$(mktemp -d "$RUNNER_TEMP/classic-XXXXXX")
arch=$(dpkg --print-architecture)
case "$arch" in
  amd64)
    archive=https://archive.ubuntu.com/ubuntu
    ab_sha=02da283f4364c586ad6f7b340b19ec8c9fc938f1d124222d28fd314d752b33ad
    siege_sha=e172079a783312c59e9be38026dc01704a58fa6942733019e6dddcbb8f2a53fc
    tsung_sha=3eda9bf41ffd18536a0c59e502735f3acd82f5b4d9cf492519e2ba6301938424
    ;;
  arm64)
    archive=https://ports.ubuntu.com/ubuntu-ports
    ab_sha=5bb3e74a7fd992e2c51e3b620ac24f2be47e7a688fa2d477e473b65b92c8e46f
    siege_sha=a93a24ed653119c11ec9e7db2180d3929c5ee72f3d23e8a5c7334aac75b83e41
    tsung_sha=9ffbe1d4a995270bbe759e40ac95436e886a417a519d5c7d849b4e4f2a842d50
    ;;
  *) echo "Unsupported classic engine architecture: $arch" >&2; exit 1 ;;
esac
repo=$(pwd)
dpkg --configure -a # A stopped attempt can leave packages half installed.
bash "$repo/scripts/ci/install-vegeta.sh"
cd "$dir"
# Mirrors can drop pool files after our index was fetched (404); refresh the index and retry.
apt_retry() {
  for i in 1 2 3; do
    apt-get update && apt-get "$@" && return 0
    echo "apt-get $1 failed (attempt $i); retrying" >&2; sleep 5
  done
  return 1
}
download() {
  curl --fail --location --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 300 "$(cached "$1")" -o "$2"
  printf '%s  %s\n' "$3" "$2" | sha256sum --check
}
download "$archive/pool/main/a/apache2/apache2-utils_2.4.66-2ubuntu2_${arch}.deb" ab.deb "$ab_sha"
download "$archive/pool/main/s/siege/siege_4.1.6-1ubuntu2_${arch}.deb" siege.deb "$siege_sha"
download "$archive/pool/universe/t/tsung/tsung_1.8.0-0.1_${arch}.deb" tsung.deb "$tsung_sha"
download "https://archive.ubuntu.com/ubuntu/pool/main/a/apache2/apache2_2.4.66.orig.tar.gz" httpd.tar.gz 442184763b60936471b88a91275f79d2407733b7aac27e345f270e8bc31c3d49
tar -xzf httpd.tar.gz httpd-2.4.66/support/ab.c
apt_retry install -y --no-install-recommends gcc patch apache2-dev libssl-dev
sh "$repo/examples/engines/apachebench/build.sh" httpd-2.4.66/support/ab.c "$dir/ab-exchange"
printf 'MINIPERF_TEST_AB_EXCHANGE_BIN=%s/ab-exchange\n' "$dir" >> "$GITHUB_ENV"
# Install signed repository dependencies, then install the exact local archives we verified.
apt_retry satisfy -y --no-install-recommends "$(dpkg-deb -f ab.deb Depends)" "$(dpkg-deb -f siege.deb Depends)" "$(dpkg-deb -f tsung.deb Depends)"
dpkg --install ab.deb siege.deb tsung.deb
printf 'MINIPERF_AB_PATH=/usr/bin/ab\nMINIPERF_SIEGE_PATH=/usr/bin/siege\nMINIPERF_TSUNG_PATH=/usr/bin/tsung\n' >> "$GITHUB_ENV"
