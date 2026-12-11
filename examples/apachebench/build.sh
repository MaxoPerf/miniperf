#!/bin/sh
# Build the optional local exchange producer from a separately obtained source.
set -eu
if [ "$#" -ne 2 ]; then echo "Usage: $0 /path/to/ab.c /output/ab" >&2; exit 2; fi
bundle=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
source_file=$1
expected=eaea039ed13ee0aa98851ede4a8d43917324199b795cc70ebfa67f059613ed91
[ "$(sha256sum < "$source_file" | cut -d' ' -f1)" = "$expected" ] || { echo "Unsupported ApacheBench source SHA-256" >&2; exit 1; }
build=$(mktemp -d)
trap 'rm -rf "$build"' EXIT
cp "$source_file" "$build/ab.c"
patch --batch --fuzz=0 "$build/ab.c" "$bundle/exchange-v1.patch"
# CPPFLAGS and LIBS can point at distribution development packages in a sysroot.
${CC:-cc} -O2 -I"$bundle" ${CPPFLAGS:--I/usr/include/apr-1.0 -I/usr/include/apache2} "$build/ab.c" ${LDFLAGS:-} ${LIBS:--lapr-1 -laprutil-1 -lssl -lcrypto -lm} -o "$2"
