# Shared by ab.sh, siege.sh and tsung.sh. Source it: `. "$(dirname "$0")/lib.sh"`.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
case $(uname -s) in Linux) os=linux ;; Darwin) os=darwin ;; MINGW*|MSYS*|CYGWIN*) os=win32 ;; *) echo "Unsupported system $(uname -s)" >&2; exit 1 ;; esac
case $(uname -m) in x86_64|amd64) arch=x64 ;; aarch64|arm64) arch=arm64 ;; *) echo "Unsupported CPU $(uname -m)" >&2; exit 1 ;; esac
jobs=$( (nproc || sysctl -n hw.ncpu) 2>/dev/null || echo 2 )
usage() { echo "Usage: $0 SOURCES_DIR OUTPUT_DIR   (SOURCES_DIR comes from: node fetch.mjs TOOL SOURCES_DIR)" >&2; exit 2; }
[ "$#" -eq 2 ] || usage
src=$(CDPATH= cd -- "$1" && pwd)
mkdir -p "$2"; out=$(CDPATH= cd -- "$2" && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
# Static OpenSSL in $work/ssl; the shipped programs do not need the system copy.
build_openssl() {
  tar -xzf "$src/openssl-3.0.19.tar.gz" -C "$work"
  target=""; [ "$os" = win32 ] && target=Cygwin-x86_64 # MSYS2 is a Cygwin system; ./config does not know its name
  (cd "$work/openssl-3.0.19" && ./Configure $target no-shared no-tests --prefix="$work/ssl" --libdir=lib >/dev/null && make -j"$jobs" >/dev/null && make install_sw >/dev/null)
}
# On Windows the programs are MSYS2 programs and need its runtime library beside them.
exe=""; [ "$os" = win32 ] && exe=.exe
add_runtime() {
  [ "$os" = win32 ] || return 0
  cp /usr/bin/msys-2.0.dll "$1/bin/"
  echo "bin/msys-2.0.dll is the MSYS2 runtime $(uname -r) (LGPL-3.0-or-later with a linking exception). Source: https://github.com/msys2/msys2-runtime" > "$1/NOTICE-msys2-runtime"
}
# add_licence ROOT FILE NAME: a licence text of something that the program links or ships goes to ROOT/licenses/NAME.
add_licence() {
  mkdir -p "$1/licenses"; cp "$2" "$1/licenses/$3"
}
# The licence texts that an archive must hold, by tool. OpenSSL is linked into all three, APR into ab, Erlang/OTP is shipped with Tsung.
licences_needed() {
  case $1 in
    ab) echo openssl-LICENSE.txt apr-LICENSE apr-NOTICE apr-util-LICENSE apr-util-NOTICE ;;
    siege) echo openssl-LICENSE.txt ;;
    tsung) echo openssl-LICENSE.txt erlang-otp-LICENSE.txt ;;
  esac
}
# pack TOOL VERSION ROOT: the archive holds ROOT's files at its top, named as the pin table expects.
pack() {
  for licence in $(licences_needed "$1"); do
    [ -s "$3/licenses/$licence" ] || { echo "$1: the archive must hold licenses/$licence" >&2; exit 1; }
  done
  [ -z "$(find "$3" -type l)" ] || { echo "$1: the archive must hold no links" >&2; exit 1; }
  tar -czf "$out/$1-$2-$os-$arch.tar.gz" -C "$3" .
  (cd "$out" && { sha256sum "$1-$2-$os-$arch.tar.gz" 2>/dev/null || shasum -a 256 "$1-$2-$os-$arch.tar.gz"; })
}
