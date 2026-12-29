# Run MiniPerf in CI

`miniperf ci` runs the project files a change could affect and reports failures in the formats CI systems read. It needs no MaxoPerf account and makes no MaxoPerf backend call.

```sh
miniperf ci --since origin/main --format junit,sarif --output artifacts/
miniperf ci --frozen --baseline main --quarantine .miniperf/quarantine.json
miniperf ci --unquarantine checkout.yml::login --evidence 5
```

## Add a check to your pipeline

Commit a test and run it in your pipeline. The file `shop.yaml`, from the [first API test](../site/guides/first-api.md#edit-the-file), loads one page of a local app. Point its addresses at your app.

<!-- file: shop.yaml -->
```yaml
version: 1
baseURL: http://127.0.0.1:41417
execution:
  - {scenario: quick, executor: http, concurrency: 10, duration: 30s}
scenarios:
  quick:
    steps:
      - request: {url: /record, status: 200}
        label: Home
reporting:
  - module: passfail
    criteria:
      - fail > 0%
      - p95 of Home > 500ms
```

```sh
npx @maxoperf/miniperf ci --tests shop.yaml
```

The app must be reachable from the CI job. The [GitHub Actions](#github-actions) and [GitLab CI](#gitlab-ci) sections show complete jobs.

## Flags

| Flag | Meaning |
| --- | --- |
| `--tests GLOB` | Project files to consider (default every `*.yml` and `*.yaml`). |
| `--since REF` | Run only files affected by `git diff REF...HEAD`; without it every file runs. |
| `--frozen` | Exit 4 (`ci` only) when a selected project's lock is stale or missing. |
| `--env NAME` | Bind an environment variable into journeys (repeatable). A bare process variable is not visible to a journey without it. |
| `--secret NAME` | Fill `${secret.NAME}` from the environment variable `NAME` (repeatable). The value is hidden in results. |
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
| 1 | A step or a check (assertion) failed, or a test could not start: a secret is missing, no AI provider works, or a sentence has no compiled steps. |
| 2 | Usage error, such as an unknown option or an environment variable that is not set. |
| 3 | A failure criterion was breached. |
| 4 | `--frozen` drift: a selected project's lock is stale or missing. Only `ci` uses 4; `miniperf run --frozen` still exits 1. |

When several files fail, the worst code wins (4 beats 3).

## What the reports say

`ci.junit.xml`, `sarif.json` and `annotations.json` name each failed step with its reason, the expected value as written and, when known, the file and line. A file that breached a failure criterion names the rule and its measured value. A file that was refused before any traffic carries the reason it was refused. Reports never hold a value found in a response. A journey that uses a driver has no step reasons and keeps the general text of its exit code.

A YAML file matched by `--tests` that has a top-level `execution` list and no journey is a workload file. `ci` does not run it and lists it as `skipped`, with `workload file` as the reason.

## A report for each results folder

Each test that runs saves a results folder in `.miniperf/results/` next to its file. `inspect DIR --html FILE` writes one of them as a page that opens offline. Run this after `miniperf ci`, also when it failed:

```sh
mkdir -p reports
find . -path '*/.miniperf/results/*/run-summary.json' | while read -r summary; do
  folder=$(dirname "$summary")
  npx @maxoperf/miniperf inspect "$folder" --html "reports/$(basename "$folder").html"
done
```

A test refused before any traffic has no results folder, so it has no page. The JUnit file names it.

## Separate test cases from CI criteria

Add this reporting section to a functional workload, such as the [repeated Mocha suite](mocha.md#repeat-a-mocha-suite). The two XML files answer different questions. Open `cases.xml` to see which tests failed or skipped. Open `gates.xml` to see which criteria failed CI.

```yaml
reporting:
  - module: final-stats
    dumpCsv: stats.csv # Summarize measured transactions.
  - module: passfail
    criteria: [fail>0] # Exit with code 3 for a failed assertion.
  - module: junit-xml
    filename: cases.xml # One row per functional case.
  - module: junit-xml
    filename: gates.xml
    dataSource: pass-fail # Only CI criteria go in this file.
```

With two passes over one success, one failed assertion and one pending test, expect six cases, four measured transactions and one triggered criterion. A triggered criterion appears as a JUnit error. A case with an unknown verdict also produces an error. When a case has no measured duration, MiniPerf omits its `time` attribute and the suite duration. A measured zero still appears as zero.

## GitHub Actions

```yaml
- uses: actions/checkout@v4
  with: {fetch-depth: 0}
- uses: MaxoPerf/miniperf/.github/actions/miniperf-ci@main
  with: {tests: 'tests/*.yaml', frozen: 'true', env: 'SHOP_URL'}
- name: Write the reports
  if: always()
  run: |
    mkdir -p reports
    find . -path '*/.miniperf/results/*/run-summary.json' | while read -r summary; do
      folder=$(dirname "$summary")
      npx --yes @maxoperf/miniperf inspect "$folder" --html "reports/$(basename "$folder").html"
    done
- uses: actions/upload-artifact@v4
  if: always()
  with: {name: miniperf-reports, path: reports/}
```

For a test that signs in, name its secrets in `secrets` and give their values in `env`:

```yaml
- uses: MaxoPerf/miniperf/.github/actions/miniperf-ci@main
  with: {tests: 'tests/*.yaml', frozen: 'true', secrets: 'PASSWORD'}
  env:
    PASSWORD: ${{ secrets.PASSWORD }}
```

The action runs the latest MiniPerf release. To pin one, set `version` (a version or an npm tag), for example `with: {version: '0.1.76'}`. It uploads `sarif.json` with `github/codeql-action/upload-sarif@v3` (give the job `security-events: write`), prints one `::error` or `::warning` workflow command per entry of `annotations.json` (none are dropped), then exits with the CLI's code. It needs only the default `GITHUB_TOKEN`.

## GitLab CI

```yaml
include:
  - remote: https://raw.githubusercontent.com/MaxoPerf/miniperf/main/ci/gitlab-miniperf.yml
```

The job runs the latest MiniPerf release. To pin one, set the variable `MINIPERF_VERSION` in your `.gitlab-ci.yml` job `miniperf-ci`. It publishes `ci.junit.xml` as a JUnit report. To keep the pages too, add this to your `.gitlab-ci.yml`:

```yaml
miniperf-ci:
  after_script:
    - mkdir -p reports
    - find . -path '*/.miniperf/results/*/run-summary.json' | while read -r summary; do folder=$(dirname "$summary"); npx --yes @maxoperf/miniperf inspect "$folder" --html "reports/$(basename "$folder").html"; done
  artifacts:
    when: always
    paths: ["$CI_PROJECT_DIR/miniperf-ci/", "reports/"]
```

To fill secrets, add `PASSWORD` as a masked CI/CD variable and run `ci` with `--secret PASSWORD` in your own `script`:

```yaml
miniperf-ci:
  script:
    - npx --yes @maxoperf/miniperf ci --frozen --secret PASSWORD --format junit --output "$CI_PROJECT_DIR/miniperf-ci"
```

## Demo

`examples/ci-demo/` has an always-green journey and a second journey that fails when `CI_DEMO_FAIL=1`, with no YAML edit:

```sh
CI_DEMO_ORIGIN=http://127.0.0.1:PORT CI_DEMO_FAIL=1 miniperf ci --tests '*.yaml' --env CI_DEMO_ORIGIN --env CI_DEMO_FAIL
```

The target must answer HTTP 500 on `/item?fail=1` and 200 otherwise. The toggled run fails the HTTP status assertion and exits 1; the other journey still passes.
