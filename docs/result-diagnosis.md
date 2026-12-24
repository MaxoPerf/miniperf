# Investigate a failed run

This guide starts with a failed run and then covers three result features that are described in detail in [Reading a local run](results.md). Each section ends with a command whose outcome you can check. None of the replay commands contact the original application.

## Why did my run fail?

Read the block that starts with `✗`. It names the step, the file and line, the request and the cause. Start a service that answers `{"state":"pending"}` on port 3000 in one terminal:

```sh
node -e "require('http').createServer((q,r)=>r.end('{\"state\":\"pending\"}')).listen(3000,'127.0.0.1')"
```

Save this as `orders.yaml`:

<!-- file: orders.yaml -->
```yaml
version: 1
scenarios:
  shop:
    steps:
      - label: Get order
        request:
          url: http://127.0.0.1:3000/orders/7
          assertJsonpath:
            - {jsonpath: $.state, expectedValue: confirmed}
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```sh
miniperf run orders.yaml
```

The run exits 1 and prints, between the live rows and the summary:

```text
✗ Get order   orders.yaml:4
  GET http://127.0.0.1:3000/orders/7 → 200 in 30 ms
  $.state  expected "confirmed", got "pending"

Failure criteria
  Result  Fails when  Actual
  FAILED  fail > 0    1
```

A wrong status, missing text, a missing element, a refused connection and a timeout are reported the same way. A failed `assert` condition prints `condition is false` with the condition. A repeated failure is printed once with a count, and after 10 blocks MiniPerf prints how many more there are.

The criteria table lists every rule with its value and `ok`, `FAILED` or `no data`, also when a step failed. Under 20 samples the summary leaves out percentiles and the histogram. `miniperf inspect --plain` then prints the average.

### Open the run again

```sh
miniperf inspect --plain
miniperf inspect --compare
miniperf inspect --html report.html
```

Without a folder, `inspect` opens the local run with saved results that ended last from the current folder. It shows the failed steps and criteria in the terminal view, in plain text and in JSON. `--compare` needs a second run and shows the change from the run before, and `--compare DIR` from the run in that folder: count, failure rate, average, p50, p95 and p99 per label. It never changes the exit code. `--html FILE` writes one page with no scripts and no network requests: verdict, target, criteria, failed steps, a table per label and two charts over time. Add `--force` to replace an existing file.

### Where response values are hidden

The value found, such as `got "pending"`, is printed only by a local run outside CI and never with `--json`. In CI the line reads `expected "confirmed", value hidden in CI`. Declared secrets, `sensitive` values and values under a credential-like name show as `[redacted]`, and query values in addresses are masked. `run-summary.json`, JUnit, SARIF, annotations, the HTML report and managed logs never hold a value found in a response. `inspect` therefore shows the expected value only. See [run summary](results.md#run-summary).

## Read a filtered percentile

A percentile comes from a histogram of response times. MiniPerf stores transaction timings in a three-significant-digit histogram. Each key is the upper equivalent of its bucket in milliseconds. Reports and criteria pick the first bucket whose cumulative count reaches the requested percentage and show its lower equivalent in seconds. A 2048 ms transaction therefore shows 2.048 s at p100, while its saved key is 2049 ms.

Filtering selects a population before the percentile is read. Merge frequencies, never percentiles: averaging two workers' p95 values is wrong.

```sh
node examples/extensions/result-aggregator/result-aggregator.mjs
miniperf inspect DIR --plain --filter=passed
miniperf inspect DIR --plain --filter=failed_error_code
```

Expect 19 passed transactions with a p99 of 10 ms and, unfiltered, one slow 503 that sets p99. An assertion-only selection with no samples reports its percentiles as unavailable, not zero. Choose levels with `modules.consolidator.percentiles`.

## Replay functional LDJSON

Select `dataFormat: functional-ldjson` on an `external-results-loader` execution. Each UTF-8 line is one case with `test_suite`, `test_case`, `status`, epoch `start_time` and `duration` in seconds. Keep those names exactly. Omit `errorsFile`, because each case carries its own error.

<!-- file: examples/performance/functional-replay/replay.yml -->
```yaml
# Turn saved functional cases into a JUnit report
# The functional consolidator reads cases.ldjson using the functional-ldjson
# format. Error body capture is off. The JUnit reporter writes checkout.xml.
settings:
  aggregator: functional-consolidator
  artifactsDir: replay-output
  captureErrorBodies: false
execution:
  - executor: external-results-loader
    scenario: checkout
    dataFile: cases.ldjson
    dataFormat: functional-ldjson
scenarios:
  checkout: {}
reporting:
  - module: junit-xml
    filename: checkout.xml
```

```sh
cd examples/performance/functional-replay
miniperf -n replay.yml
```

The [saved cases](../examples/performance/functional-replay/cases.ldjson) are the input. Open `checkout.xml`: it holds four cases, including a skipped case, a failed assertion and a broken test. A successful import can contain failed tests, so read the report before treating the run as passing.

## Find out why a request failed

Supported local adapters capture and redact failed HTTP exchanges by default. Counts always include failures. A retained exchange is a representative sample, so 100 errors do not imply 100 bodies. A missing body means the format never recorded it, capture was disabled, or the payload was not text.

<!-- file: load.yaml -->
```yaml
execution:
  - scenario: checkout
    concurrency: 2
    iterations: 5
scenarios:
  checkout:
    requests:
      - http://127.0.0.1:8787/?item=atlas  # Your own test server.
```

```sh
miniperf inspect DIR --tier=request --filter=failed_error_code --show-evidence
miniperf -o settings.capture-error-bodies=false -o settings.artifactsDir=results-private load.yaml
```

The first command prints retained exchanges. The second turns capture off for one run, so inspection shows `evidence_retained: false` and an empty evidence array while counts and failure criteria stay the same. Use a fresh directory for each run and omit `--show-evidence` when sharing output.

## Diagnose a failed functional test process

Check the native exit status and the test report together. A lost test process can exit before it writes a report. MiniPerf keeps separate `STDOUT` and `STDERR` excerpts in the process error so verbose progress logs cannot hide the error channel. Nonempty channels share an 8,192-character budget. Each can use up to 4,096 characters plus any unused space from the other. The runner marks shortened excerpts with `[truncated]`.

Scheduled .NET runs reserve stdout for native worker acknowledgements. Inspect stderr and the [case event file](dotnet-load.md) for those runs. Sensitive adapters can suppress output entirely. Review diagnostic text before sharing it with an agent or including it in a ticket.

## Failure evidence

Supported local adapters capture and redact failed HTTP exchanges by default. To turn this off, set `settings.captureErrorBodies: false` as a YAML boolean, or pass `-o settings.captureErrorBodies=false`. The alternate spelling `settings.capture-error-bodies` also works in YAML and dotted overrides. Use each option once per mapping. A CLI override replaces the file setting even if the spelling differs.

```yaml
settings:
  captureErrorBodies: false
```

To disable capture for one local run and check a new result directory, use the following commands with a generated k6 request list.

<!-- file: load.yaml -->
```yaml
execution:
  - executor: k6
    scenario: checkout
    concurrency: 2
    iterations: 5
scenarios:
  checkout:
    requests:
      - http://127.0.0.1:8787/?item=atlas  # Your own test server.
```

```sh
miniperf -o settings.capture-error-bodies=false -o settings.artifactsDir=results-private load.yaml
miniperf inspect results-private --filter=failed_error_code --show-evidence
```

Expect `evidence_retained: false` and an empty evidence array. Counts and failure criteria still include failed requests. The flag controls MiniPerf’s exchange snapshots. Native logs and source files can still contain sensitive data. Use a fresh directory for each run. Omit `--show-evidence` to keep retained exchanges out of inspection output. `inspect` applies the text and header redaction again when it reads a snapshot, so a file saved by an older writer is also masked in terminal, plain and JSON output.

On a managed load worker the assignment determines capture. Check the MaxoPerf test setting and the assigned image’s capture capability before expecting bodies.

The error stream groups failures by second and identity and records how many samples they represent. The separate evidence snapshot can contain the status, headers and bounded body text of a representative exchange. An error count of 100 does not imply 100 retained bodies. A missing body can mean the format never recorded it, capture was disabled, or the payload was unsuitable for text display. Use the error counts for rates and use the captured exchange to investigate a particular failure.

For a saved Locust or Molotov run, set `DIR` to the artifact directory and inspect the request tier.

```sh
miniperf inspect "$DIR" --tier=request --filter=failed_error_code --show-evidence
```

A captured HTTP 503 appears with its request label and status. For a Locust response check that failed on HTTP 200, switch to `--filter=failed_assertion`. A Molotov scenario assertion belongs to `--tier=transaction` and has no HTTP exchange of its own. If the request body or response is unavailable, check whether the client streamed it. MiniPerf leaves unread response bytes for your script.

Both Python hooks mark new failed exchanges with `sample_kind: request`. Keep the [scoped snapshot and its companion file](terminal.md) together when copying the run. Older captures without a tier retain their original transaction scope.
