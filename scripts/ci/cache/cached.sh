#!/usr/bin/env bash
# cached <address> prints the address that a script downloads from: our download cache in CI, the source elsewhere.
cached() { if [[ -n "${CI_CACHE_LOCAL:-}" && "$1" == https://* ]]; then echo "$CI_CACHE_LOCAL/${1#https://}"; else echo "$1"; fi; }
