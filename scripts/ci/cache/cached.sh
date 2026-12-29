#!/usr/bin/env bash
# cached <https address> prints the address that a script downloads from: our download cache in CI, the source elsewhere.
cached() { if [ -n "${CI_CACHE_LOCAL:-}" ]; then echo "$CI_CACHE_LOCAL/${1#https://}"; else echo "$1"; fi; }
