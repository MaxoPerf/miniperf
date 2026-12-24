#!/usr/bin/env bash
# docs-commands.sh, and a generated browser journey on genuine Safari.
set -euo pipefail
bash scripts/ci/legs/docs-commands.sh
sudo /usr/bin/safaridriver --enable
python3 -m venv "$RUNNER_TEMP/safari-venv"
"$RUNNER_TEMP/safari-venv/bin/python" -m pip install 'pytest==8.3.4' 'selenium==4.37.0'
export MINIPERF_TEST_SELENIUM_PYTEST="$RUNNER_TEMP/safari-venv/bin/pytest"
node --test --test-name-pattern='^Safari:' --test-reporter=./scripts/ci/require-all-tests.mjs test/selenium-local-journey.test.mjs | tee "$RUNNER_TEMP/safari.tap"
grep -Eq '^ok [0-9]+ - Safari:' "$RUNNER_TEMP/safari.tap"
