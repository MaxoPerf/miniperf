#!/bin/sh
# Tsung for Windows: the compiled Erlang modules of the Linux build (they are the same on each system) with the official
# Erlang/OTP for Windows. Run on Windows in Git Bash: sh tsung-windows.sh SOURCES_DIR OUTPUT_DIR LINUX_ARCHIVE
linux=$3; set -- "$1" "$2"
. "$(dirname "$0")/lib.sh"
[ "$os" = win32 ] || { echo "Run this on Windows" >&2; exit 1; }
root="$work/root"; mkdir -p "$root" "$work/otp"
tar -xzf "$linux" -C "$root"
libraries=$(ls "$root/erlang/lib")
rm -rf "$root/erlang" "$root/bin" # The start script is bash; MiniPerf starts erl.exe itself.
# Git Bash has no unzip; the tar of Windows reads zip files.
/c/Windows/System32/tar.exe -xf "$(cygpath -w "$src/otp_win64_27.3.4.zip")" -C "$(cygpath -w "$work/otp")"
mkdir -p "$root/erlang/lib"
cp -R "$work/otp/bin" "$work/otp/releases" "$root/erlang/"
mkdir -p "$root/erlang/erts-15.2.7"; cp -R "$work/otp/erts-15.2.7/bin" "$root/erlang/erts-15.2.7/"
for library in $libraries; do [ ! -d "$work/otp/lib/$library" ] || cp -R "$work/otp/lib/$library" "$root/erlang/lib/"; done
find "$root/erlang" -name '*.pdb' -delete; rm -f "$root/erlang/erts-15.2.7/bin/beam.debug.smp.dll"
# Erlang needs the Visual C++ runtime, which a clean Windows does not have. Microsoft allows a private copy beside the program.
for dll in vcruntime140.dll vcruntime140_1.dll msvcp140.dll; do
  for dir in "$root/erlang/bin" "$root/erlang/erts-15.2.7/bin"; do cp "/c/Windows/System32/$dll" "$dir/"; done
done
pack tsung 1.8.0 "$root"
