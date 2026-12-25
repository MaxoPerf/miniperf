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
  (cd "$work/openssl-3.0.19" && ./config no-shared no-tests --prefix="$work/ssl" --libdir=lib >/dev/null && make -j"$jobs" >/dev/null && make install_sw >/dev/null)
}
# pack TOOL VERSION ROOT: the archive holds ROOT's files at its top, named as the pin table expects.
pack() {
  [ -z "$(find "$3" -type l)" ] || { echo "$1: the archive must hold no links" >&2; exit 1; }
  tar -czf "$out/$1-$2-$os-$arch.tar.gz" -C "$3" .
  (cd "$out" && { sha256sum "$1-$2-$os-$arch.tar.gz" 2>/dev/null || shasum -a 256 "$1-$2-$os-$arch.tar.gz"; })
}
