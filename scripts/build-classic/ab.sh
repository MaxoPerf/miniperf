#!/bin/sh
# ApacheBench from the pinned Apache HTTP Server source, with static APR and OpenSSL: sh ab.sh SOURCES_DIR OUTPUT_DIR
. "$(dirname "$0")/lib.sh"
build_openssl
# MSYS2 declares dup3 and other calls that APR finds only for GNU sources.
[ "$os" != win32 ] || export CPPFLAGS=-D_GNU_SOURCE
tar -xzf "$src/httpd-2.4.66.tar.gz" -C "$work"
tar -xzf "$src/apr-1.7.6.tar.gz" -C "$work"
tar -xzf "$src/apr-util-1.6.3.tar.gz" -C "$work"
(cd "$work/apr-1.7.6" && ./configure --disable-shared --prefix="$work/deps" >/dev/null && make -j"$jobs" >/dev/null && make install >/dev/null)
(cd "$work/apr-util-1.6.3" && ./configure --disable-shared --prefix="$work/deps" --with-apr="$work/deps" --without-crypto --without-sqlite3 --without-pgsql --without-mysql --without-berkeley-db --without-gdbm --without-ldap --without-odbc --without-iconv >/dev/null && make -j"$jobs" >/dev/null && make install >/dev/null)
httpd="$work/httpd-2.4.66"
: > "$work/ap_config_auto.h"
root="$work/root"; mkdir -p "$root/bin"
${CC:-cc} -O2 ${CPPFLAGS:-} -DHAVE_OPENSSL -I"$work" -I"$httpd/include" -I"$work/deps/include/apr-1" -I"$work/ssl/include" \
  "$httpd/support/ab.c" "$work/deps/lib/libaprutil-1.a" "$work/deps/lib/libapr-1.a" "$work/ssl/lib/libssl.a" "$work/ssl/lib/libcrypto.a" \
  -lm -lpthread -ldl -o "$root/bin/ab$exe"
add_runtime "$root"
cp "$httpd/LICENSE" "$root/LICENSE"; cp "$httpd/NOTICE" "$root/NOTICE"
add_licence "$root" "$work/openssl-3.0.19/LICENSE.txt" openssl-LICENSE.txt
for part in apr-1.7.6:apr apr-util-1.6.3:apr-util; do
  add_licence "$root" "$work/${part%%:*}/LICENSE" "${part##*:}-LICENSE"; add_licence "$root" "$work/${part%%:*}/NOTICE" "${part##*:}-NOTICE"
done
"$root/bin/ab" -V | head -1
pack ab 2.4.66 "$root"
