#!/usr/bin/env bash
# Builds the public site once and checks its guides, links, addresses and downloads. Then replays the stored
# AI answers of the prompt database; no provider is called.
set -euo pipefail
# Ubuntu 24.04 blocks the user namespaces of Chrome's sandbox by default.
sudo sysctl -w kernel.apparmor_restrict_unprivileged_userns=0
MINIPERF_TEST_CHROME="$(command -v google-chrome)"
export MINIPERF_TEST_CHROME
npm run pack:cli
python3 -m venv "$RUNNER_TEMP/docs-env"
export PATH="$RUNNER_TEMP/docs-env/bin:$PATH"
python -m pip install -r site/requirements.txt
# Pages show their YAML and use the short forms.
node scripts/embed-yaml.mjs
(cd site && python -B -m unittest discover -p 'test_*.py')
site="$RUNNER_TEMP/public"
python -B site/build.py "$site"
cp site/CNAME "$site/CNAME"
python site/check_library.py "$site"
python -B site/audit_clips.py
python site/check_seo.py "$site"
python site/check_addresses.py "$site"
python -m http.server 41838 --bind 127.0.0.1 --directory "$site" &
server=$!
trap 'kill "$server" 2>/dev/null || true' EXIT
node site/check-library.mjs http://127.0.0.1:41838
node scripts/check-schemas.mjs
npm run check:prompts
