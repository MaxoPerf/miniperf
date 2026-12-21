# MiniPerf in CI

`miniperf ci` runs the project files a change could affect and reports failures in the formats CI systems read. It needs no MaxoPerf account and makes no MaxoPerf backend call.

```sh
miniperf ci --since origin/main --format junit,sarif --output artifacts/
miniperf ci --frozen --baseline main --quarantine .miniperf/quarantine.json
miniperf ci --unquarantine checkout.yml::login --evidence 5
```

## Flags

| Flag | Meaning |
| --- | --- |
| `--tests GLOB` | Project files to consider (default every `*.yml` and `*.yaml`). |
| `--since REF` | Run only files affected by `git diff REF...HEAD`; without it every file runs. |
| `--frozen` | Fail with exit code 4 when a selected project's lock is stale or missing. |
| `--env NAME` | Bind an environment variable into journeys (repeatable). A bare process variable is not visible to a journey without it. |
| `--format junit,sarif` | Reports to write. `annotations.json` is always written. |
| `--output DIR` | Directory for `ci.junit.xml`, `sarif.json` and `annotations.json`. |
| `--baseline REF\|FILE` | Compare with an earlier run. Informational: it never changes the exit code. |
| `--quarantine FILE` | Quarantine file (default `.miniperf/quarantine.json`). Quarantined failures are reported as skipped or warnings, never hidden, and do not flip the exit code. |
| `--no-quarantine` | Ignore the quarantine file for this run. |
| `--unquarantine ID` with `--evidence N` | Release a test after `N` consecutive recorded green runs in `.miniperf/ci-history.json`. |

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | Every selected test passed (quarantined failures do not block). |
| 1 | Unexpected error. |
| 2 | Usage or configuration error. |
| 3 | A failure criterion or assertion was breached. |
| 4 | `--frozen` drift: a selected project's lock is stale or missing. Only `ci` uses 4; `miniperf run --frozen` still exits 1. |

When several files fail, the worst code wins (4 beats 3).

## GitHub Actions

```yaml
- uses: actions/checkout@v4
  with: {fetch-depth: 0}
- uses: MaxoPerf/miniperf/.github/actions/miniperf-ci@main
  with: {tests: 'tests/*.yaml', frozen: 'true', env: 'SHOP_URL'}
```

The action runs the pinned CLI, uploads `sarif.json` with `github/codeql-action/upload-sarif@v3` (give the job `security-events: write`), prints one `::error` or `::warning` workflow command per entry of `annotations.json` (none are dropped), then exits with the CLI's code. It needs only the default `GITHUB_TOKEN`.

## GitLab CI

```yaml
include:
  - remote: https://raw.githubusercontent.com/MaxoPerf/miniperf/main/ci/gitlab-miniperf.yml
```

The `miniperf-ci` job publishes `ci.junit.xml` as a JUnit report.

## Demo

`examples/ci-demo/` has an always-green journey and a second journey that fails when `CI_DEMO_FAIL=1`, with no YAML edit:

```sh
CI_DEMO_ORIGIN=http://127.0.0.1:PORT CI_DEMO_FAIL=1 miniperf ci --tests '*.yaml' --env CI_DEMO_ORIGIN --env CI_DEMO_FAIL
```

The target must answer HTTP 500 on `/item?fail=1` and 200 otherwise. The toggled run fails the HTTP status assertion and exits 1; the other journey still passes.
