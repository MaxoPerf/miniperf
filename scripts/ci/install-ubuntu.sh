#!/usr/bin/env bash
# These Ubuntu 24.04 runner dependencies need only the signed distribution
# archive. Keep optional vendor feeds out of both update and install.
set -euo pipefail
sources=/etc/apt/sources.list.d/ubuntu.sources
test -s "$sources"
apt=(sudo apt-get -o "Dir::Etc::sourcelist=$sources" -o Dir::Etc::sourceparts=- -o Acquire::Retries=3)
"${apt[@]}" update
"${apt[@]}" install -y --no-install-recommends "$@"
