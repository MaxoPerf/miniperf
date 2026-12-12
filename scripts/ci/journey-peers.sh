#!/usr/bin/env bash
# Run from a built checkout. Warm npm's cache with npm ci first.
set -euo pipefail
previous=a11bfb2a67047c571126296391933d5312386803
root="$PWD"
scratch="$(mktemp -d "$root/.journey-peers-XXXXXX")"
trap 'node -e "require(\"node:fs\").rmSync(process.argv[1], {recursive:true,force:true})" "$scratch"' EXIT
export TMPDIR="$scratch" npm_config_offline=true npm_config_audit=false npm_config_fund=false
mkdir "$scratch/source"
git archive "$previous" | tar -xf - -C "$scratch/source"
(
  cd "$scratch/source"
  npm ci --ignore-scripts
  npm run build
) >&2
install_peer() (
  mkdir "$scratch/$1"
  cd "$scratch/$1"
  printf '%s\n' '{"name":"journey-reader","private":true,"version":"1.0.0"}' > package.json
  npm pack --ignore-scripts "$2/packages/sdk" --silent
  npm pack --ignore-scripts "$2" --silent
  npm install --ignore-scripts --omit=dev ./*.tgz
)
install_peer previous "$scratch/source" >&2
install_peer current "$root" >&2
node scripts/ci/journey-peers.mjs "$scratch" "$previous"
