#!/bin/sh
# Siege (GPL-3.0-or-later) from the pinned source with static OpenSSL: sh siege.sh SOURCES_DIR OUTPUT_DIR
. "$(dirname "$0")/lib.sh"
build_openssl
tar -xzf "$src/siege-4.1.6.tar.gz" -C "$work"
cd "$work/siege-4.1.6"
# Siege keeps a thread id in a size_t and declares functions without parameters. New compilers refuse both by default.
CFLAGS="-O2 -std=gnu17 -Wno-int-conversion" CPPFLAGS="-I$work/ssl/include" LDFLAGS="-L$work/ssl/lib" LIBS="-ldl -lpthread" ./configure --with-ssl="$work/ssl" --without-zlib >/dev/null
make -j"$jobs" >/dev/null
root="$work/root"; mkdir -p "$root/bin"
grep -q "define HAVE_SSL 1" include/config.h || { echo "siege was configured without SSL" >&2; exit 1; }
cp "src/siege$exe" "$root/bin/"; cp COPYING "$root/LICENSE"; add_licence "$root" "$work/openssl-3.0.19/LICENSE.txt" openssl-LICENSE.txt; add_runtime "$root"
"$root/bin/siege" --version 2>&1 | head -1
pack siege 4.1.6 "$root"
# GPL: the exact source and the build scripts are published beside the program.
mkdir -p "$work/source"; cp "$src/siege-4.1.6.tar.gz" "$work/source/"; cp "$here"/*.sh "$here"/fetch.mjs "$here"/sources.json "$work/source/"
tar -czf "$out/siege-4.1.6-source.tar.gz" -C "$work/source" .
