#!/bin/sh
# Tsung (GPL-2.0-or-later) with its own Erlang/OTP runtime, relocatable: sh tsung.sh SOURCES_DIR OUTPUT_DIR
. "$(dirname "$0")/lib.sh"
build_openssl
tar -xzf "$src/otp_src_27.3.4.tar.gz" -C "$work"
tar -xzf "$src/v1.8.0.tar.gz" -C "$work"
erl="$work/erlang"
(cd "$work/otp_src_27.3.4" && ./configure --prefix="$erl" --with-ssl="$work/ssl" --disable-dynamic-ssl-lib \
  --without-javac --without-wx --without-odbc --without-debugger --without-observer --without-et --without-megaco --without-diameter >/dev/null \
  && make -j"$jobs" >/dev/null && make install >/dev/null)
root="$work/root"; mkdir -p "$root"
(cd "$work/tsung-1.8.0" && ./configure --prefix="$root" --with-erlang="$erl/bin" >/dev/null && make >/dev/null && make install >/dev/null)
cp -RL "$erl/lib/erlang" "$root/erlang" # -L: the installer refuses links, so epmd is a copy
# The programs were written with the build folders in them. Resolve both from the script's own place instead.
sed -i.bak -e 's#^ROOTDIR=.*#ROOTDIR=$(CDPATH= cd -- "$(dirname -- "$0")/.." \&\& pwd)#' "$root/erlang/bin/erl" "$root/erlang/bin/start" 2>/dev/null || true
sed -i.bak -e 's#^INSTALL_DIR=.*#BASE=$(CDPATH= cd -- "$(dirname -- "$0")/.." \&\& pwd); INSTALL_DIR=$BASE/lib/tsung#' \
  -e 's#^ERL=.*#ERL=$BASE/erlang/bin/erl#' "$root/bin/tsung"
find "$root" -name '*.bak' -delete
cp "$work/tsung-1.8.0/COPYING" "$root/LICENSE"
add_licence "$root" "$work/openssl-3.0.19/LICENSE.txt" openssl-LICENSE.txt
add_licence "$root" "$work/otp_src_27.3.4/LICENSE.txt" erlang-otp-LICENSE.txt
[ ! -f "$work/otp_src_27.3.4/NOTICE" ] || add_licence "$root" "$work/otp_src_27.3.4/NOTICE" erlang-otp-NOTICE
"$root/bin/tsung" -v 2>&1 | head -2
pack tsung 1.8.0 "$root"
mkdir -p "$work/source"; cp "$src/v1.8.0.tar.gz" "$work/source/tsung-1.8.0.tar.gz"; cp "$here"/*.sh "$here"/fetch.mjs "$here"/sources.json "$work/source/"
tar -czf "$out/tsung-1.8.0-source.tar.gz" -C "$work/source" .
