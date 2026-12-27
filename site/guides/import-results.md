# Import results from another tool

Use `miniperf inspect DIR` to read a saved MiniPerf run with its original verdict. Use `external-results-loader` to import measurements from a file, evaluate new criteria and save a separate report. The loader reads local files. It does not launch JMeter or k6, contact the original application or need a MaxoPerf account.

List the readers included in your installed CLI.

```bash
miniperf inspect --formats --plain
```

For scripts, use `miniperf inspect --formats --json`. The `detected` list names formats MiniPerf can recognize from content. The `explicit` list needs a `dataFormat` key. The SDK exposes `replayFormats()` and the local MCP resource `miniperf://capabilities` exposes the same lists under `replayFormats`.

## Prepare two JMeter files

Use Node.js 22.16 or later (not 23) and npm. Install MiniPerf once, then work in a new directory. The recorded JMeter example uses a POSIX shell. After installation everything below runs offline.

```bash
npm install -g @maxoperf/miniperf
miniperf --version
mkdir replay-lab
cd replay-lab
```

Create two small JMeter CSV fixtures. Both record the same two checkout times, 40 and 60 milliseconds. The second fixture has a failed content check even though the server returned HTTP 200.

```bash
cat > good.jtl <<'DATA'
timeStamp,elapsed,label,responseCode,success,failureMessage
1710000000000,40,Checkout,200,true,
1710000000100,60,Checkout,200,true,
DATA

cat > bad.jtl <<'DATA'
timeStamp,elapsed,label,responseCode,success,failureMessage
1710000000000,40,Checkout,200,true,
1710000000100,60,Checkout,200,false,Confirmation missing
DATA
```

Save the following as `import.yaml` in the same directory. The criterion describes a violation. Any measured failure makes this run fail after MiniPerf reads the whole file.

<!-- file: import.yaml -->
```yaml
settings:
  artifactsDir: passed  # Save each import in a separate directory.
execution:
  - executor: external-results-loader
    scenario: checkout
scenarios:
  checkout:
    dataFile: good.jtl  # Resolve the source beside this YAML file.
reporting:
  - module: passfail
    criteria:
      - 'fail>0, continue as failed'  # Read every sample before failing.
```

## Verify a passing import

Run the import and print the saved totals. The `-n` flag skips system and user configuration. The `-q` flag limits run messages to warnings and errors. The `sed` filter hides the latest-second line to keep the whole-run numbers in view.

```bash
miniperf -n -q import.yaml &&
miniperf inspect passed --plain | sed '/^Latest second/d'
```

Look for `Original run COMPLETED · exit 0`, two transactions, zero known failures and p95 of 60 ms. The timestamps come from the JTL. Replay reads the records without waiting for the original test duration.

## Inspect a failed assertion

Override just the input and output paths. Capture the import status before running any inspection command.

```bash
status=0
miniperf -n -q -o scenarios.checkout.dataFile=bad.jtl \
  -o settings.artifactsDir=failed import.yaml || status=$?
echo "Import exit $status"
miniperf inspect failed --filter=failed_assertion --plain
```

Expect exit 3. The filtered view contains one failed transaction at 60 ms. For the assertion message, redirect the inspection output to get JSON.

```bash
miniperf inspect failed --filter=failed_assertion > assertion.json
```

Open `assertion.json`. The first entry in `summary.errors` has code `200` and message `Confirmation missing`. In CI, keep the import exit status. A successful inspection returns zero even when `run_verdict.exit_code` is 3.

## Re-evaluate the same samples

Suppose you want to test a policy that allows one failure. Override the first criterion in the first reporting module. Quote the expression so the shell passes the comparison to MiniPerf.

```bash
miniperf -n -q -o scenarios.checkout.dataFile=bad.jtl \
  -o settings.artifactsDir=tolerated \
  -o 'reporting.0.criteria.0=fail>1, continue as failed' import.yaml
miniperf inspect tolerated --plain
```

| Directory | Source | Violation | Transactions | Known failures | p95 | Import exit |
| --- | --- | --- | --- | --- | --- | --- |
| `passed` | `good.jtl` | More than zero failures | 2 | 0 | 60 ms | 0 |
| `failed` | `bad.jtl` | More than zero failures | 2 | 1 | 60 ms | 3 |
| `tolerated` | `bad.jtl` | More than one failure | 2 | 1 | 60 ms | 0 |

If the original JTL is gone, you can re-evaluate the saved MiniPerf streams. Use the KPI file for counts and timing, and the matching error file for details. Keep both in the original directory.

```bash
miniperf -n -q -o scenarios.checkout.dataFile=failed/maxoperf-kpis.ldjson \
  -o scenarios.checkout.errorsFile=failed/maxoperf-errors.ldjson \
  -o settings.artifactsDir=rerun \
  -o 'reporting.0.criteria.0=fail>1, continue as failed' import.yaml
miniperf inspect rerun --plain
```

The totals should match `tolerated`. Import each population once. Loading both the JTL and its aggregated KPI rows in the same run risks counting the same work twice.

## Import native k6 JSON

Use `samples.jsonl` from a MiniPerf k6 executor directory or the point file from a previous `k6 run --out json=points.json my-test.js` run. For this offline exercise, create one example duration point. Its `expected_response` tag marks HTTP 418 as an accepted response.

```bash
cat > points.json <<'DATA'
{"metric":"http_req_duration","type":"Point","data":{"time":"2025-01-03T03:04:05.123Z","value":35,"tags":{"name":"Checkout","status":"418","expected_response":"true","scenario":"books"}}}
DATA

miniperf -n -q -o scenarios.checkout.dataFile=points.json \
  -o scenarios.checkout.dataFormat=k6-json \
  -o settings.artifactsDir=k6-results import.yaml
miniperf inspect k6-results --tier=transaction --plain
```

Expect one transaction, zero failures and p95 of 35 ms. The reader counts each `http_req_duration` point once. The accompanying `http_reqs` counter adds no second sample. Native checks cannot reliably identify the request they checked. The file also lacks response bodies and the original k6 process exit code. Use your own criteria when you need an import verdict.

## Replay a saved JUnit XML report

`junit-xml` requires an explicit `dataFormat`; it is not auto-detected like the JMeter JTL above. Case name and classname join with `::` into the transaction label. A case needs a `time` in seconds and relies on the enclosing `<testsuite>` (or `<testsuites>`) `timestamp` unless the case itself has one.

Create a passing two-case suite.

```bash
cat > suite.xml <<'DATA'
<testsuites timestamp="2026-01-01T10:00:00Z"><testsuite><testcase classname="checkout" name="reserve" time="0.04"/><testcase classname="checkout" name="pay" time="0.06"/></testsuite></testsuites>
DATA
```

Save this as `junit.yaml` in the same directory.

<!-- file: junit.yaml -->
```yaml
execution:
  - executor: external-results-loader
    scenario: suite
scenarios:
  suite:
    dataFile: suite.xml  # JUnit XML rooted at testsuite or testsuites
    dataFormat: junit-xml
reporting:
  - module: passfail
    criteria:
      - 'fail>0, continue as failed'
```

```bash
miniperf -n -q -o settings.artifactsDir=junit-passed junit.yaml
miniperf inspect junit-passed --plain
```

Expect two transactions, zero known failures and p95 of 60 ms, the slower of the two recorded cases.

Now add a `<failure>` to the second case. A message containing `assert` makes the loader classify it as `failed_assertion` instead of an unclassified broken case.

```bash
cat > broken.xml <<'DATA'
<testsuites timestamp="2026-01-01T10:00:00Z"><testsuite><testcase classname="checkout" name="reserve" time="0.04"/><testcase classname="checkout" name="pay" time="0.06"><failure message="assert confirmation == true"/></testcase></testsuite></testsuites>
DATA

miniperf -n -q -o scenarios.suite.dataFile=broken.xml \
  -o settings.artifactsDir=junit-failed junit.yaml
miniperf inspect junit-failed --filter=failed_assertion --plain
```

Expect exit 3, one failed transaction and `known failures 1`. Redirect to JSON for the message.

```bash
miniperf inspect junit-failed --filter=failed_assertion > assertion.json
```

`summary.errors[0].message` is `assert confirmation == true`. A `<error>` element instead of `<failure>` reports the same case as unclassified rather than a known assertion failure.

## Choose a supported input

Detection uses file contents. Omit `dataFormat` for detected inputs. The explicit selectors below can be set on the execution or scenario. Both `dataFormat` and `data-format` work. Keep native field names exactly as recorded.

| File | Selection | What the loader can recover |
| --- | --- | --- |
| JMeter CSV JTL | Detected | Header with `timeStamp`, `elapsed` and `label`. Use epoch milliseconds and preserve `success` and `failureMessage` for verdicts. |
| JMeter XML JTL | Detected | XML test results, including saved assertions. Use `errorsFile` for a separate JMeter error listener file. Captured HTTP details depend on the listener settings. |
| k6 JSON points | Detected or `k6-json` | One native `Metric` or `Point` object per line. HTTP duration points provide transaction timings, labels and available status and verdict tags. |
| k6 CSV | Detected | Native header beginning with `metric_name` and Unix-second timestamps. Counts come from `http_reqs`. Durations must match the second and tags. |
| Gatling text log | Detected | A versioned `RUN` record and tab-separated `REQUEST` records with or without groups. By default `GROUP` summaries add no extra samples. For binary logs use `gatling-binary` below. |
| ApacheBench timing TSV | Detected | The native `-g` header and timing rows. Per-request outcomes are unavailable. |
| MiniPerf aggregate LDJSON | Detected | Saved KPI and error records. Preserve the matching `miniperf-untimed.ldjson` beside the KPI file if it contains untimed markers. |
| Functional case LDJSON | `functional-ldjson` required | Each case includes `test_suite`, `test_case`, `status`, `start_time` (epoch seconds) and `duration` (seconds). Choose `settings.aggregator: functional-consolidator` to retain skipped cases. |
| Remote pytest or Selenium case journal | `remote-pytest` or `remote-selenium` required | Keep the matching `report.xml` beside `cases.ndjson`. Remote Selenium uses the pytest runner. |
| Remote Playwright case journal | `remote-playwright` required | Keep the matching `report.json` beside `cases.ndjson`. |
| MiniPerf Locust master `samples.jsonl` | `locust-workers` required | Completed worker reports only. Inspect request counts and averages. Percentiles are unavailable. |
| Phantom phout | `phantom-phout` required | Completed 12-column tab-separated snapshot only, up to 100,000 samples and 16 MiB. Use `phantomFullLog` for matching HTTP evidence. |

## Count Gatling checkout transactions

Suppose checkout sends two requests inside a group and one receipt request outside it. Use this small text log to compare the two ways of counting the same traffic. The tab characters separate Gatling fields.

```bash
printf '%b\n' \
  'RUN\torders.Check\tcheck\t1735905845000\t\t3.9.5' \
  'REQUEST\tcheckout\tadd\t1735905845010\t1735905845024\tOK' \
  'REQUEST\tcheckout\tpay\t1735905845030\t1735905845038\tOK' \
  'GROUP\tcheckout\t1735905845010\t1735905845038\t22\tOK' \
  'REQUEST\t\treceipt\t1735905845040\t1735905845050\tOK' > checkout.log
```

Save this as `grouped.yaml`. The loader reads a finished file without contacting the store.

<!-- file: grouped.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: checkout.log  # Detect the Gatling text format from RUN.
    gatlingGroups: transactions  # Count each outer group once.
settings:
  artifactsDir: grouped  # Keep the second run in a separate directory.
```

```bash
miniperf -n -q grouped.yaml
miniperf inspect grouped --tier=transaction --plain
miniperf -n -q -o execution.0.gatlingGroups=requests -o settings.artifactsDir=individual grouped.yaml
miniperf inspect individual --tier=transaction --plain
```

The first run counts two samples. Checkout takes 22 ms of cumulative request time, excluding the 6 ms gap. The receipt takes 10 ms. The second run counts three requests. Choose `transactions` when comparing outer group totals across reports. Leave the option out for individual requests.

## Import a finished native report

For each format in this table, set `dataFormat` explicitly and point `dataFile` at **one complete local file up to 16 MiB**. The loader accepts up to 100,000 events per file. One test case can produce several events. To import several files as separate workers, use `dataFilePattern` in place of `dataFile`. Omit `tail` and sidecars such as `errorsFile` or `phantomFullLog`. Wait for the writer to finish before importing. The line formats may be larger: `apiritif-ldjson`, `dotnet-ndjson`, `grinder-log`, `locust-requests`, `molotov-json`, `selenium-ldjson`, `siege-csv`, `testng-tsv`, `tsung-log` and `vegeta-json`. MiniPerf reads such a file in blocks up to 4 GiB, with no event limit and each record within 16 MiB. Some readers accept only shorter records, as their pages say. It reads the file twice so that an invalid record near the end publishes nothing. The report supplies measurements. Your MiniPerf criteria determine the new verdict.

| Required `dataFormat` | File to use | What to check |
| --- | --- | --- |
| `gatling-binary` | Gatling 3.13 and 3.14 binary `simulation.log` | Request labels, groups and durations. A message from a failed check is a failed assertion. Other failures are errors. |
| `vegeta-json` | One result per line from `vegeta encode -to=json` | Request latency is in nanoseconds. A summary or raw binary attack file lacks the required JSON records. |
| `grinder-log` | One worker’s CSV `-data.log` | Keep the `Test`, `Start time (ms since Epoch)`, `Test time` and `Errors` columns. Transactions use the test number as their label. |
| `tsung-log` | Tsung HTTP protocol `.dump` | Use newline-terminated records with 13 semicolon-separated fields. The interval statistics in `tsung.log` lack individual requests. |
| `locust-requests` | MiniPerf’s local Locust listener file `samples.jsonl` | Each request counts once. Exchange records add no samples. Locust statistics CSV and worker summaries lack request timings. |
| `testng-tsv` | MiniPerf TestNG listener’s `testng-results.tsv` | Keep all eight tab-separated fields per case, including empty trailing fields, and the final `complete` line. |
| `trx` | .NET TRX XML | Use flat `UnitTestResult` entries under `TestRun/Results` with `testName`, `outcome` and `startTime`. |
| `playwright-json` | Playwright Test JSON reporter output | The reader uses the last result of each test, including its `startTime` and status. It does not open trace attachments. |
| `junit-xml` | JUnit XML rooted at `testsuite` or `testsuites` | Supply `timestamp` on each named `testcase` or its enclosing suite. Case `time` is in seconds. |
| `apiritif-ldjson` | Generated Apiritif `iterations.ldjson` | Uses the recorded case start and duration. For a scripted JUnit report use `junit-xml`. |
| `dotnet-ndjson` | MiniPerf .NET `case-events.ndjson` | The file omits framework identity. Preserve the completion sidecar separately. |
| `mocha-json` | Mocha JSON reporter | Suite start anchors all cases. Per-test start times are unavailable. |
| `mocha-isolated-json` | MiniPerf isolated Mocha case | Reads one case with its own start time. |
| `molotov-json` | MiniPerf Molotov hook `samples.jsonl` | Keeps transactions and requests. Unlinked mixed tiers cannot be uploaded as a linked journey. |
| `newman-json` | Newman JSON reporter | Uses run start unless a matching MiniPerf receipt supplies a request timestamp. |
| `robot-xml` | Robot Framework `output.xml` | Set `TZ` to the source time zone for unzoned dates. Ambiguous local times need explicit offsets. |
| `selenium-ldjson` | Saved MiniPerf Selenium `transactions.ldjson` | Keep a copy before temporary runner files are cleaned up. A partial final line fails validation. |
| `siege-csv` | Siege verbose CSV captured in UTC | Timestamps have second precision. The CSV omits the time zone and worker concurrency. |

TRX, Playwright and JUnit require ISO 8601 timestamps with a time zone, such as `2025-01-03T03:04:05Z`. Skipped cases do not count as transactions.

For a one-request example, create a local Locust listener record in the lab directory.

```bash
cat > samples.jsonl <<'DATA'
{"kind":"request","label":"Checkout","timestampMs":1710000000000,"elapsedMs":40,"outcome":"passed","code":"200","message":"","status":200}
DATA
```

Save this as `locust.yaml` beside the file.

<!-- file: locust.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl
    dataFormat: locust-requests  # k6 also writes a file named samples.jsonl.
```

```bash
miniperf -n -q -o settings.artifactsDir=locust-results locust.yaml &&
miniperf inspect locust-results --tier=request --plain
```

Expect one request, zero failures and p95 of 40 ms. If `samples.jsonl` contains `"kind":"worker"` rows, use the [master reader](merge-results.md#replay-locust-master-reports).

## Replay remote test cases

Use `external-results-loader` to replay completed remote artifacts offline. Set `dataFile` to the saved `cases.ndjson`. MiniPerf also reads the final report from the same directory. Use `report.xml` for `remote-pytest` and `remote-selenium`, or `report.json` for `remote-playwright`. Use regular files from the same run. Avoid symbolic links and hard links.

Try this synthetic pytest pair in a fresh directory. The journal records one completed case. The final report includes that case and one more. Both clocks use explicit UTC timestamps.

```bash
mkdir native
cat > native/cases.ndjson <<'DATA'
{"xml":"<testsuite timestamp='2026-01-01T10:00:00.100Z'><testcase classname='shop' name='browse' time='0.025'/></testsuite>","concurrency":1}
DATA
cat > native/report.xml <<'DATA'
<testsuite timestamp="2026-01-01T10:00:00.200Z">
  <testcase classname="shop" name="browse" time="0.025"/>
  <testcase classname="shop" name="checkout" time="0.045"/>
</testsuite>
DATA
cat > replay.yaml <<'YAML'
execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: remote-pytest
    dataFile: native/cases.ndjson  # MiniPerf also reads native/report.xml.
YAML
miniperf -n -q -o settings.artifactsDir=case-results replay.yaml &&
miniperf inspect case-results --tier=transaction --plain
```

Expect **two passed transactions**. MiniPerf keeps the journal time for `browse` and takes `checkout` from the final report. Each journal occurrence matches one final occurrence, so repeated invocations still count separately. A missing or conflicting report stops the import. Importing the final report again as a separate execution would count the cases twice.

If any Playwright test allows retries, the worker disables journal writes for the suite. To import the last attempt of each test, use `dataFormat: playwright-json` with `dataFile: native/report.json`.

For a Playwright run with a journal, keep the original reporting settings in the scenario. For example, use the following scenario for a run that recorded leaf steps and excluded setup work.

```yaml
# part of a file
scenarios:
  shop:
    dataFormat: remote-playwright
    dataFile: native/cases.ndjson  # Requires native/report.json.
    reportGranularity: step-leaf
    reportExcludePrefix: 'setup:'
```

Keep each journal record on one newline-terminated line of at most 1 MiB. Use ISO 8601 timestamps with a time zone. The pair must fit within 16 MiB and produce at most 100,000 events. Omit `tail`, file patterns and additional sidecars. In a manifest, use one entry such as `{"worker":"west","format":"remote-pytest","file":"west/cases.ndjson"}`. MiniPerf reads the sibling report automatically.

## Replay a saved TestNG report

Start with a saved copy of `testng-results.tsv` from MiniPerf’s TestNG listener. Selenium runs with `runner: testng` also use this listener. Use a separate artifacts directory for the original run. Each completed listener run saves `testng-*/testng-results.tsv` there. It keeps case names, timestamps, durations and assertion outcomes and omits exception messages and traces. Run the example in that file’s directory. TestNG suite XML and HTML reports use different formats.

Run these commands beside your saved file. Replay reads the recorded case times without launching Java or a browser.

```bash
cat > replay-testng.yaml <<'YAML'
execution:
  - executor: external-results-loader
    dataFile: testng-results.tsv  # Completed listener output
    dataFormat: testng-tsv
YAML
miniperf -n -q -o settings.artifactsDir=testng-replay replay-testng.yaml &&
miniperf inspect testng-replay --tier=transaction --plain
```

Check one transaction per passed or failed case. Skipped cases produce no transaction. A missing `complete` line means the snapshot is incomplete. Retrieve the finished file instead of adding the marker yourself.

For several independent suites, use one entry per worker in a [manifest](merge-results.md#replay-two-worker-snapshots-together), such as `{"worker":"east","file":"east.tsv","format":"testng-tsv"}`.

## Import a result directory

Point `dataFile` at a directory inside the project and name the format of its reports. Every file is one complete report from one worker, and the file name becomes `event.workerId`.

```yaml
execution:
  - executor: external-results-loader
    dataFormat: locust-requests
    dataFile: results  # A directory of finished reports.
```

A directory may hold up to 64 reports. Files starting with a dot are ignored. Subdirectories, links and filenames with spaces or other punctuation besides `.`, `_` and `-` stop the import. The size and event limits of a manifest apply. Clock offsets and split reports need a [manifest](merge-results.md).

## Skip retried reports

A retried upload often leaves a second copy of a report, or a shorter partial copy of a file that was still growing. With `duplicates: skip`, MiniPerf counts a report once when another has the same bytes or starts with all of its bytes, and prints a warning naming the skipped worker. Repeated lines inside one report are separate samples and stay. Skipping is the default for a directory. A manifest names independent workers, so its default is `duplicates: keep`.

```yaml
execution:
  - executor: external-results-loader
    dataFormat: manifest-v1
    dataFile: results/index.json
    duplicates: skip
```

MiniPerf compares whole reports only. It does not detect two files that overlap in the middle, or a retry rewritten with different bytes such as a second XML report.

## Select a version, import every file and capture raw events

Set `dataFormatVersion` (or `data-format-version`) next to `dataFormat` to require a reader revision. An unsupported number fails before any sample is read and names the supported ones. Every built-in reader has revision 1.

A `dataFilePattern` with a completed `dataFormat` imports every matching file as its own worker, in ASCII name order, up to 64 files. A pattern without `dataFormat` still follows the newest file, and `tail` keeps that behavior.

Stream-only producers, such as SDK events, remote case journals or an external command, can write a `miniperf-capture` file. The first line is `{"format":"miniperf-capture","version":1}`. Each following line is one sample with `timestamp` (epoch milliseconds), `sampleKind`, `label`, `outcome`, `elapsedMs` and optional `stepLabel`, `responseCode`, `bytes`, `connectMs`, `latencyMs` and `error`. Unknown fields are rejected. Call `writeCapture(records)` from the SDK to write one. NUnit 3 `test-run` XML and xUnit v2 `assemblies` XML import with `nunit-xml` and `xunit-xml`. Each case needs a time zone, and an xUnit case shares its assembly start.

Import logs progress every 4,096 samples. An SDK caller can pass an `importProgress` function in the execution settings to receive `{phase, events, done}`. Cancellation stops the import between samples, and each sample is awaited before the next.

An imported KPI stream keeps the verdict of the run that wrote it. `miniperf inspect --plain` prints `Source run FAILED · exit 3` under the import's own verdict, and the import's exit code still follows its own criteria.

## Troubleshoot an import

| Symptom | Check |
| --- | --- |
| Several runs appear in one directory | Use a fresh `artifactsDir` for every import. Use `inspect` on a directory and `dataFile` on an individual file. |
| A wildcard finds the wrong JTL | Use `dataFilePattern` instead of `dataFile`. It selects the lexically last match. Zero-pad sequence numbers and exclude sidecars from the pattern. Use separate executions for independent sources. |
| A growing JTL times out | Put `tail: true`, `waitForFile: 30s` and `resultsTimeout: 5s` on the execution. The first timeout bounds the wait for samples. The second ends the run after inactivity. An execution-level file or pattern overrides the scenario selection. Increase it for long pauses between writes. Phantom requires a finished snapshot. |
| An import fails on the last record | Check for a truncated write. A complete final k6 object can omit the newline. A partial object fails the import even when earlier samples were valid. |
| Exit 0 but the expected measurements are missing | Verify a positive count on the intended tier. Inspect saved MiniPerf streams with `--tier=request` or `--tier=step` when appropriate. A criterion with unavailable data cannot trigger. |
| A failure has no response body | Check whether the producer saved the exchange and whether capture was enabled. Review sensitive content before using `--show-evidence` or sharing the original file. |

The [import format reference](https://github.com/MaxoPerf/miniperf/blob/main/docs/import-formats.md) lists, for every native format, how to produce the file, its version and size limits, and what it cannot supply.
