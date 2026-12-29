#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "${BASH_SOURCE[0]}")/cache/cached.sh"
: "${RUNNER_TEMP:?}" "${GITHUB_ENV:?}"
dir=$(mktemp -d "$RUNNER_TEMP/vegeta-XXXXXX")
arch=$(dpkg --print-architecture)
case "$arch" in
  amd64) sha=e8759ce45c14e18374bdccd3ba6068197bc3a9f9b7e484db3837f701b9d12e61 ;;
  arm64) sha=950381173a5575e25e8e086f36fc03bf65d61a2433329b48e41e1cb5e4133bba ;;
  *) echo "Unsupported Vegeta architecture: $arch" >&2; exit 1 ;;
esac
cd "$dir"
curl --fail --location --retry 5 --retry-all-errors --retry-delay 5 --connect-timeout 20 --max-time 300 "$(cached "https://github.com/tsenart/vegeta/releases/download/v12.13.0/vegeta_12.13.0_linux_${arch}.tar.gz")" -o vegeta.tar.gz
printf '%s  %s\n' "$sha" vegeta.tar.gz | sha256sum --check
tar -xzf vegeta.tar.gz vegeta
printf 'MINIPERF_VEGETA_PATH=%s/vegeta\n' "$dir" >> "$GITHUB_ENV"
printf 'MINIPERF_NATIVE_VEGETA_ARCHIVE=%s/vegeta.tar.gz\n' "$dir" >> "$GITHUB_ENV"
