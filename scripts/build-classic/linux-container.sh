#!/bin/sh
# Build one tool in Ubuntu 22.04 (glibc 2.35, so the result runs on Ubuntu 22.04, Debian 12 and later): sh linux-container.sh TOOL SOURCES_DIR OUTPUT_DIR
set -eu
[ "$#" -eq 3 ] || { echo "Usage: $0 ab|siege|tsung SOURCES_DIR OUTPUT_DIR" >&2; exit 2; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); mkdir -p "$3"
docker run --rm ${CI_CACHE_LOCAL:+--network host -e http_proxy=$CI_CACHE_LOCAL} -v "$here:/build:ro" -v "$(CDPATH= cd -- "$2" && pwd):/src:ro" -v "$(CDPATH= cd -- "$3" && pwd):/out" ubuntu:22.04 \
  sh -c 'apt-get update -qq && apt-get install -y -qq --no-install-recommends build-essential perl ca-certificates libncurses-dev libexpat1-dev autoconf automake libtool m4 >/dev/null && sh /build/"$0".sh /src /out' "$1"
