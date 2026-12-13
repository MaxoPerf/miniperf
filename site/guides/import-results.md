# Import saved test results and try a new failure rule

Use `miniperf inspect DIR` to read a saved MiniPerf run with its original verdict. Use `external-results-loader` to import measurements from a file, evaluate new criteria and save a separate report. The loader reads local files. It does not launch JMeter or k6, contact the original application or need a MaxoPerf account.

## Prepare two JMeter files

Use Node.js 22.12 or later and npm. Install MiniPerf once, then work in a new directory. The examples use a POSIX shell and MiniPerf 0.1.1. After installation everything below runs offline.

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

## Choose a supported input

Detection uses file contents. Omit `dataFormat` for detected inputs. The explicit selectors below can be set on the execution or scenario. Both `dataFormat` and `data-format` work. Keep native field names exactly as recorded.

| File | Selection | What the loader can recover |
| --- | --- | --- |
| JMeter CSV JTL | Detected | Header with `timeStamp`, `elapsed` and `label`. Use epoch milliseconds and preserve `success` and `failureMessage` for verdicts. |
| JMeter XML JTL | Detected | XML test results, including saved assertions. Use `errorsFile` for a separate JMeter error listener file. Captured HTTP details depend on the listener settings. |
| k6 JSON points | Detected or `k6-json` | One native `Metric` or `Point` object per line. HTTP duration points provide transaction timings, labels and available status and verdict tags. |
| k6 CSV | Detected | Native header beginning with `metric_name` and Unix-second timestamps. Counts come from `http_reqs`. Durations must match the second and tags. |
| Gatling text log | Detected | A versioned `RUN` record and tab-separated, ungrouped `REQUEST` records. Binary simulation logs require a different reader. |
| ApacheBench timing TSV | Detected | The native `-g` header and timing rows. Per-request outcomes are unavailable. |
| MiniPerf aggregate LDJSON | Detected | Saved KPI and error records. Preserve the matching `miniperf-untimed.ldjson` beside the KPI file if it contains untimed markers. |
| Functional case LDJSON | `functional-ldjson` required | Each case includes `test_suite`, `test_case`, `status`, `start_time` (epoch seconds) and `duration` (seconds). Choose `settings.aggregator: functional-consolidator` to retain skipped cases. |
| Phantom phout | `phantom-phout` required | Completed 12-column tab-separated snapshot only, up to 100,000 samples and 16 MiB. Use `phantomFullLog` for matching HTTP evidence. |

A live executor can support inputs that the external loader cannot read directly. For example, a k6 summary export, JUnit XML report, Locust statistics CSV or Playwright report cannot replace these source files. If MiniPerf ran the test, look for its saved KPI and error streams.

## Troubleshoot an import

| Symptom | Check |
| --- | --- |
| Several runs appear in one directory | Use a fresh `artifactsDir` for every import. Use `inspect` on a directory and `dataFile` on an individual file. |
| A wildcard finds the wrong report | Use `dataFilePattern` instead of `dataFile`. It selects the lexically last match. Zero-pad sequence numbers and exclude sidecars from the pattern. Use separate executions for independent sources. |
| A growing file times out | Put `tail: true`, `waitForFile: 30s` and `resultsTimeout: 5s` on the execution. The first timeout bounds the wait for samples. The second ends the run after inactivity. An execution-level file or pattern overrides the scenario selection. Increase it for long pauses between writes. Phantom requires a finished snapshot. |
| An import fails on the last record | Check for a truncated write. A complete final k6 object can omit the newline. A partial object fails the import even when earlier samples were valid. |
| Exit 0 but the expected measurements are missing | Verify a positive count on the intended tier. Inspect saved MiniPerf streams with `--tier=request` or `--tier=step` when appropriate. A criterion with unavailable data cannot trigger. |
| A failure has no response body | Check whether the producer saved the exchange and whether capture was enabled. Review sensitive content before using `--show-evidence` or sharing the original file. |
