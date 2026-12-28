# How native reports are read

What MiniPerf reads from the report of each engine, and how a replay of a saved report differs from a live run. To import a file, follow [Import results from another tool](../site/guides/import-results.md). [Import formats](import-formats.md) lists every format.

## Replay a completed native report

Use `external-results-loader` to evaluate saved measurements offline. It runs no native tool and sends no requests to the original target. The new verdict reflects your MiniPerf criteria. The original process exit code cannot be inferred from the samples.

For a local example, save this single Locust listener record as `samples.jsonl` in an empty directory.

```json
{"kind":"request","label":"Checkout","timestampMs":1710000000000,"elapsedMs":40,"outcome":"passed","code":"200","message":"","status":200}
```

Save `replay.yaml` beside it.

<!-- file: replay.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl  # One finished file relative to the project directory
    dataFormat: locust-requests  # The filename alone cannot identify the reader
```

```bash
miniperf -n -o settings.artifactsDir=replayed replay.yaml &&
miniperf inspect replayed --tier=request --plain &&
miniperf project report replayed --output report.json
```

Expect one passed request taking 40 ms and zero transactions. Check the count on the tier shown below. Exit 0 alone cannot confirm that a criterion had measurements to evaluate.

| Explicit `dataFormat` | Completed input | `inspect` tier |
| --- | --- | --- |
| `gatling-binary` | Gatling 3.13 and 3.14 binary `simulation.log` with request records. The KO message selects assertion failure for a failed check, otherwise error. A check renamed with `.name(...)` counts as an error. | `request` |
| `grinder-log` | One worker’s CSV `-data.log` with `Test`, `Start time (ms since Epoch)`, `Test time` and `Errors`. Labels use the test number. | `transaction` |
| `locust-requests` | MiniPerf’s local Locust listener `samples.jsonl`. Exchange records add no samples. Worker summaries lack individual timings. | `request` |
| `tsung-log` | HTTP protocol `.dump` with 13 semicolon-separated fields per newline-terminated record. Interval statistics in `tsung.log` lack these records. | `request` |
| `vegeta-json` | One result per line from `vegeta encode -to=json`. MiniPerf converts latency from nanoseconds to milliseconds. | `request` |
| `junit-xml` | JUnit XML with `timestamp` on each case or its enclosing suite. Case `time` is in seconds. | `transaction` |
| `playwright-json` | Playwright Test JSON reporter output. Only the last result of each test supplies `startTime`, status and any recorded steps. | `transaction`, also `step` when present |
| `testng-tsv` | A saved `testng-results.tsv` from MiniPerf’s TestNG listener, including Selenium with `runner: testng`. Preserve the final `complete` line. | `transaction` |
| `trx` | .NET TRX XML with flat `UnitTestResult` entries under `TestRun/Results`, including `testName`, `outcome` and `startTime`. | `transaction` |
| `apiritif-ldjson` | Generated Apiritif `iterations.ldjson` | `transaction` |
| `dotnet-ndjson` | NUnit or xUnit `case-events.ndjson`. The file omits framework identity. | `transaction` |
| `mocha-json` | Mocha JSON reporter using the suite start clock | `transaction` |
| `mocha-isolated-json` | One isolated Mocha case with its own clock | `transaction` |
| `molotov-json` | Molotov hook output with separate request and transaction records | `transaction`, `request` |
| `newman-json` | Newman JSON reporter with run start or a matching request receipt | `transaction` |
| `robot-xml` | Robot Framework XML. Set `TZ` to the source zone for local times. | `transaction`, `step` |
| `selenium-ldjson` | Captured MiniPerf Selenium `transactions.ldjson` | `transaction` |
| `siege-csv` | Siege verbose CSV captured in UTC | `transaction` |

Discover installed formats using `miniperf inspect --formats --json`, the SDK function `replayFormats()` or the `replayFormats` field of `miniperf://capabilities`. Use `--plain` for terminal output. Choose `dataFormat` from the exact list for your installed version. An explicit format must match the input.

When the artifacts directory differs from the project directory, each completed listener run saves `testng-*/testng-results.tsv` with empty message and trace fields. The original diagnostic file is temporary. Each row has eight tab-separated fields in order — status, start time in epoch milliseconds, elapsed milliseconds, method, fully qualified method, assertion flag, message and stack trace. Method names, message and trace use Base64-encoded UTF-8. Preserve empty trailing fields. See [Replay a saved TestNG report](../site/guides/import-results.md#replay-a-saved-testng-report).

JUnit, Playwright and TRX require ISO 8601 timestamps with a time zone. Skipped cases contribute no transaction. A case, its transaction and each step count separately toward the file limit.

<!-- report inventory -->
### Find the report for your executor

Check the report content as well as the filename. Functional and remote adapters often use temporary files. Save a copy at the producer before cleanup or generate an independent report. A listed reader can recover only what the file records.

Run `miniperf inspect --formats --json` and look under `producers` for the same mapping and compatible module class names. SDK and MCP clients can read `replayFormats().producers` and `miniperf://capabilities` respectively.

| Executor or source | Report or input | Choose a matching `dataFormat` | What to check |
| --- | --- | --- | --- |
| `ab` | `samples.tsv` | `ab-tsv` | GNUplot timings omit HTTP outcomes. |
| `apiritif` | `iterations.ldjson`, `junit.xml` | `apiritif-ldjson`, `junit-xml` | Use the iteration stream for generated tests. Wrapper XML loses iteration detail. |
| `external` | `stdout.log`, `stderr.log`, `capture.ndjson` | `miniperf-capture` | Have the command write a capture file, or use a report in a known format. Exit status cannot establish per-request outcomes. |
| `external-results-loader` | `manifest JSON`, `functional LDJSON` | `manifest-v1`, `functional-ldjson` | Input formats. A manifest combines completed worker reports. |
| `gatling` | `simulation.log` | `gatling-text`, `gatling-binary` | Use text for 3.3–3.12 and binary for 3.13–3.14. Use matching host byte order for binary UTF-16. Text replay preserves 3.10 requests without assuming connection times. Group summaries are not additional requests. |
| `grinder` | `*-data.log` | `grinder-log` | Labels are Test N. The replay does not read label logs. |
| `jmeter` | `samples.jtl` | `jmeter-csv`, `jmeter-xml` | Check the content. Missing assertion evidence can leave CSV failures unclassified. |
| `journey` | `maxoperf-kpis.ldjson`, `maxoperf-errors.ldjson`, `capture.ndjson`, `report.json` | `miniperf-ldjson`, `miniperf-capture`, `miniperf-report` | Host aggregates, a capture file for raw SDK and stream-only observations, or a portable report exported from an earlier run (labels stay digests). Use errorsFile for the error stream. AI traces are separate. |
| `junit` | `*.xml` | `junit-xml` | Use a nonempty engine report with zoned timestamps. |
| `k6` | `samples.jsonl`, `<worker>.jsonl`, `k6 CSV` | `k6-json`, `k6-csv` | Use one worker per point stream. CSV needs the native header and Unix seconds. |
| `locust` | `samples.jsonl` | `locust-requests`, `locust-workers` | Choose request records or completed master deltas. Master statistics have no individual latency distribution. |
| `mocha` | `native.json` | `mocha-json`, `mocha-isolated-json` | Use suite or isolated case JSON for single runs. Scheduled passes publish case events without a retained native JSON file. |
| `molotov` | `samples.jsonl` | `molotov-json` | Request and transaction records. Exchange evidence stays local. |
| `monitoring` | `monitor signals` | No direct reader | Monitoring observations are separate from request samples. |
| `newman` | `native.json` | `newman-json` | Stock reports use the run epoch when per-request receipts are absent. |
| `nunit` | `results.trx`, `case-events.ndjson`, `TestResult.xml` | `trx`, `dotnet-ndjson`, `nunit-xml`, `miniperf-capture` | Use flat TRX, native host events or NUnit 3 XML with zoned start times. Capture files carry stream-only observations. |
| `phantom` | `phout` | `phantom-phout` | Replay only. Supply phantomFullLog for matching HTTP evidence. |
| `playwright` | `playwright.json` | `playwright-json` | Final attempt per test. Attachments are not reopened. |
| `pytest` | `junit.xml` | `junit-xml` | Cases or enclosing suites need timestamps with a time zone. |
| `remote-jmeter` | `kpi.jtl` | `jmeter-csv`, `jmeter-xml` | Save a copy before bridge cleanup. Select by content. |
| `remote-junit` | `TEST-junit-jupiter.xml` | `junit-xml` | The live bridge selects Jupiter only. |
| `remote-playwright` | `report.json`, `cases.ndjson` | `playwright-json`, `remote-playwright` | Choose the final JSON alone or the paired journal with the original step reporting options. |
| `remote-pytest` | `report.xml`, `cases.ndjson` | `junit-xml`, `remote-pytest` | Choose the XML alone or the paired journal and report. Only remote-pytest records peak concurrency. |
| `remote-selenium` | `report.xml`, `cases.ndjson` | `junit-xml`, `remote-selenium` | Choose the XML alone or the paired journal and report. Only remote-pytest records peak concurrency. |
| `robot` | `output.xml` | `robot-xml` | Set TZ for unzoned times. Reused output paths can retain only the last iteration. |
| `sdk` | `maxoperf-kpis.ldjson`, `maxoperf-errors.ldjson`, `capture.ndjson`, `report.json` | `miniperf-ldjson`, `miniperf-capture`, `miniperf-report` | Host aggregates, a capture file for raw SDK and stream-only observations, or a portable report exported from an earlier run (labels stay digests). Use errorsFile for the error stream. AI traces are separate. |
| `selenium` | `transactions.ldjson`, `junit.xml`, `testng-results.tsv` | `selenium-ldjson`, `junit-xml`, `testng-tsv` | Choose the generated journey, Python or TestNG report respectively. |
| `siege` | `stdout.log` | `siege-csv` | Timestamped verbose CSV. Times without a zone use UTC. |
| `testng` | `testng/junitreports/*.xml`, `testng-results.tsv` | `junit-xml`, `testng-tsv` | The MiniPerf listener writes eight tab-separated fields and a final complete marker. |
| `tsung` | `*.dump` | `tsung-log` | Use a nonempty 13-field HTTP protocol dump. |
| `vegeta` | `results.gob`, `<index>.gob` | `vegeta-json` | Convert retained Gob with vegeta encode -to=json before replay. |
| `wdio` | `*.xml` | `junit-xml` | Replay each JUnit reporter file separately. Cross-file assertion attempts are unavailable. |
| `xunit` | `results.trx`, `case-events.ndjson`, `xunit.xml` | `trx`, `dotnet-ndjson`, `xunit-xml`, `miniperf-capture` | Use flat TRX, native host events or xUnit v2 XML with a zoned assembly time. Cases share their assembly start. Capture files carry stream-only observations. |

<!-- end report inventory -->

### Replay completed remote cases

Choose the paired reader when you saved the worker's `cases.ndjson` journal and its final report together. Set `dataFile` to the journal. Use `dataFormat: remote-pytest` or `remote-selenium` for a sibling `report.xml`, or `remote-playwright` for `report.json`. With Playwright, repeat the original `reportGranularity` and `reportExcludePrefix` settings. If you have only the final report, choose its standalone format in the table above.

The loader checks both regular files for changes and rejects links. Each newline-terminated journal record represents one attempt. MiniPerf matches repeated occurrences individually, keeps the journal clock and adds cases present only in the final report. Unzoned pytest suite times can confirm journal entries but cannot supply a missing clock. A mismatch fails the whole import before any sample reaches the aggregator. Only remote pytest journals with recorded concurrency contribute worker peaks.

Use the package root for programmatic replay. Both inputs are Buffers, copied before the reader yields. The pair is limited to 16 MiB, each journal line to 1 MiB and the result to 100,000 events. The reader runs offline.

```js
import { readFile } from 'node:fs/promises';
import { readRemoteCases } from '@maxoperf/miniperf';

const events = await readRemoteCases(
  'remote-pytest',
  await readFile('native/cases.ndjson'),
  await readFile('native/report.xml'),
  { scenarioId: 'shop', signal: AbortSignal.timeout(5000) },
);
console.log(events.filter(event => event.kind === 'functional-case').length);
```

### How snapshot replay works

For the readers in the [completed input table](#replay-a-completed-native-report), specify `dataFormat` and one nonempty regular `dataFile` up to 16 MiB. Wait for the writer to finish. Omit `tail: true`, `dataFilePattern`, `errorsFile` and `phantomFullLog`. The loader checks for truncation and changes during the read, closes the file and validates the entire snapshot before emitting anything. The import fails if the final record is malformed or the snapshot yields fewer than 1 or more than 100,000 events.

Replay uses the same bytes even if the file is replaced. Each check emits at most 256 events under `external-results-loader` with the configured scenario identity. Pause and resume preserve the position. Pacing delays each event and cancellation can interrupt the wait. Shutdown releases the iterator.

### Merge completed worker reports

Set `dataFormat: manifest-v1` and point `dataFile` at a project-relative JSON index with `version: 1`. Give each of the 1–64 entries in `shards` a unique `worker` ID. Set `format` per worker or inherit the index default. Choose exactly one source per worker, relative to the index directory.

| Source in the JSON entry | Read order |
| --- | --- |
| `"file": "report.csv"` | One complete report |
| `"files": ["part-1.csv", "part-2.csv"]` | Segments in the listed order |
| `"pattern": "nested/part-*.csv"` | Matches in ASCII lexical order. Pad numbers so `part-02.csv` precedes `part-10.csv`. |

MiniPerf joins each worker’s raw bytes before parsing, even if a split falls inside a record. It adds no separators and removes no duplicates. Include the CSV header only once. Give independently generated reports separate worker IDs.

Use `*` only in the filename. Patterns match visible names containing only `[A-Za-z0-9._-]`. MiniPerf scans at most 4,096 entries per directory. The index may be up to 256 KiB. Across all workers, use at most 256 segments. A manifest may total 10,000,000 events: MiniPerf keeps up to 100,000 in memory, spills sorted runs to a private owner-only temporary directory and merges them, then deletes the directory. Runs go under `MINIPERF_SPILL_DIR` when set, otherwise under `<project>/.miniperf/tmp` (created owner-only on disk, never the memory-backed `/tmp` unless there is no project directory). Aggregate readers (`locust-workers`, `miniperf-report`, `miniperf-ldjson`) cannot spill and stay at 100,000. Set `MINIPERF_MANIFEST_MEMORY_EVENTS` and `MINIPERF_MANIFEST_MAX_EVENTS` to lower either bound.

The formats in `replayFormats().manifest.streaming.formats` share 4 GiB of input. The loader reads one worker at a time in 64 KiB blocks. Each non-XML record including its line ending must fit in 16 MiB. JMeter XML uses the incremental XML reader’s own field and nesting limits. The other formats share 16 MiB of input, including required sibling reports.

The loader retains normalized events for sorting and validates all sources before publishing. Streamed events can total up to 64 MiB measured as UTF-8 JSON. Process memory also includes object overhead, snapshots and parser state. Cancellation is cooperative between reads and deliveries. The loader waits for each consumer call to settle before sending the next event and delivers at most 256 per check.

Choose `format` from `replayFormats().manifest.formats`. The snapshot formats above, including `testng-tsv`, work alongside `jmeter-csv`, `jmeter-xml`, `k6-json`, `k6-csv`, `ab-tsv`, `gatling-text` and `functional-ldjson`. See [how to combine JMeter and k6](../site/guides/merge-results.md#combine-jmeter-csv-and-k6-json). Add `phantom-phout` for transactions without full-log evidence. For `remote-pytest`, `remote-selenium` or `remote-playwright`, set `file` to the worker’s `cases.ndjson`. Its sibling final report counts as a second segment. Both files undergo the same path, size and change checks as every other input. Omit scenario-level `dataFilePattern`, optional sidecars, `tail` and nested manifests.

Use a separate manifest for the formats in `manifest.aggregateFormats`. Combine `locust-workers` master deltas and timed `miniperf-ldjson` populations only when they cover independent work. Every worker must contribute KPI rows. Include its error rows in the same stream or append the matching nonempty error file with `files`. Use whole-second clock offsets, such as `offsetMs: -1000`. MiniPerf shifts the bucket and its concurrency readings together and preserves the source executor and scenario. It retains recorded runner IDs, using the worker ID for unpartitioned rows. A runner must belong to one worker. Conflicting run IDs or rows stop the import before publication. Use single-file replay for timing-unavailable markers with their required sidecar.

MiniPerf adds each optional `offsetMs` to the recorded clock before merging. Ties follow manifest order and then file order. Each event carries `workerId` and retains any original reader ID as `nativeWorkerId`. Saved totals combine workers by scenario, label and sample tier. Inspect requests and transactions separately when mixing formats. A copied file under a different worker counts again.

### Review before sharing

The readers redact recognized sensitive patterns, but labels, URL paths, failure text and stack traces can still reveal private data. Review the source and local artifacts before sharing. Replay cannot recover HTTP evidence from these snapshots. It ignores Locust exchange bodies and Vegeta headers and bodies, and never opens Playwright attachment paths.

The `miniperf project report` command in [the first example](#replay-a-completed-native-report) writes a local [external report](../site/guides/exchange.md#prepare-a-report-without-sending-test-traffic) without uploading it. The SDK equivalent is `await externalReport(directory)`. Imported reports carry `schemaVersion: 2`, `executor: external-results-loader`, `provenance: external` and `trusted: false`. Per-second buckets preserve the measured tiers. Label hashes remain linkable across reports even though raw messages and bodies are omitted. Missing timings, unclassified failures or inconsistent totals can block export. Use `miniperf inspect` on the saved directory to investigate.

## Replay completed master deltas

Save the master's `samples.jsonl` after the last worker exits. The live runner and offline reader both use `LocustWorkers` to accumulate late counts and replace the concurrency gauge for each reporting worker. A repeated input line adds work again. Keep each delta once. The request listener and master write different records to the same filename.

```yaml
execution:
  - executor: external-results-loader
    dataFormat: locust-workers  # Only completed master deltas
    dataFile: samples.jsonl     # No connection to the original workers
```

Run `miniperf -n -q -o settings.artifactsDir=replayed master.yaml` after saving the YAML as `master.yaml`. Compare `miniperf inspect replayed --tier=request` with the original. Use counts and averages for criteria when timing is available. The file lacks individual durations, so a p95 threshold cannot be evaluated.

For the SDK, call `await readLocustWorkers(buffer, scenarioId, scenarioRef, signal)` from `@maxoperf/miniperf`. The reader returns validated KPI and error events. A malformed record rejects the whole batch. A master file can contain up to 64 MiB with 8 MiB per line. The aggregate output limit is 100,000 rows and 64 MiB. Do not mix master deltas into individual-sample manifests or supply additional error files. For a single local runner, choose `locust-requests`.

## Replay native k6 JSON

Keep the `samples.jsonl` file from the k6 executor directory or use a point file created by k6 with `--out json=points.json`. Replay works offline without k6 or access to the original target. Save this configuration as `replay.yaml` beside `points.json`.

```yaml
execution:
  - executor: external-results-loader
    scenario: books
    dataFile: points.json  # One native Metric or Point object per line
    dataFormat: k6-json  # Optional when detecting the format by content
scenarios:
  books: {}  # Give imported measurements a stable scenario name.
reporting:
  - module: passfail
    criteria:
      - 'fail>0, continue as failed'  # Evaluate the imported transactions.
```

Run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`. Inspect the saved data with `miniperf inspect replayed --tier=transaction --plain`. A measured failure triggers exit 3 with this criterion. The native process exit and threshold verdict are absent from the point file. Replaying a run evaluates the criteria you supply now.

The reader accepts both `dataFormat` and `data-format`. Each `http_req_duration` point produces one transaction with millisecond timing. Matching `http_reqs` counters never add another sample. The live and offline readers use the same label, status, expected-response and VU rules. A standalone `checks` point cannot identify which request it checked. Response bodies are absent. Omit `errorsFile`.

The JSON and CSV readers exclude MiniPerf runtime bridge calls carrying both `name=__miniperf_runtime` and `miniperf_internal=runtime`. When k6 supplies an actual URL it must also identify a loopback host. k6 may replace the URL with the custom name. Avoid using both reserved tags together on your own requests.

For a growing file, set `tail: true` and allow enough `resultsTimeout` for the longest pause between writes. Replay buffers a split line and accepts a complete final object without a newline. A corrupt final object fails the import. Keep records below the 8 MiB input buffer limit. The correlation window holds up to 200,000 duration points or 64 MiB of request records. A summary export, a JSON array or a stream without HTTP duration points cannot supply this report.

## Import saved results

`miniperf import <file-or-directory> --format <name> [--format-version <n>] [--output <dir>] [--report <file>] [--plain|--json]` reads saved results with a named reader and records them as a run you can open with `inspect`.
`--format-version` picks a supported reader revision and refuses the rest. An imported run keeps the verdict of its source run beside its own, and the exit code follows the import's own criteria.
`--report` writes a portable report that the `miniperf-report` reader imports again with equal outcomes. In a terminal the import opens the inspect screen.

## Select the input for replay

Use `external-results-loader` to read an existing report. For several completed worker files, [replay one manifest](../site/guides/merge-results.md#replay-two-worker-snapshots-together). For a directory where a producer writes a new JMeter CSV, save this as `replay.yaml` and run `miniperf replay.yaml`.

```yaml
execution:
  - executor: external-results-loader
    scenario: checkout
    dataFilePattern: "reports/run-*.csv"
    tail: true
    waitForFile: 30s
    resultsTimeout: 5s
scenarios:
  checkout:
    dataFile: reports/archive.csv
```

The execution replaces the scenario’s input selector. Here the archive is ignored even if nothing matches. For a snapshot, use `dataFile` on the execution and omit `tail`. Both `dataFilePattern` and `data-file-pattern` refer to the same option.

The reader chooses the lexically last path. Zero-pad sequence numbers so `run-10.csv` sorts after `run-09.csv`. If that file is empty the reader waits in tail mode. After choosing a nonempty file it stays on that path. Keep a paired `errorsFile` outside the pattern.

In tail mode `waitForFile` bounds the wait for the first observation. After reading samples, `resultsTimeout` ends the replay when the reader stops making progress. Without tail mode, a missing input fails the snapshot immediately.

### Gatling groups

[Compare the same checkout twice](../site/guides/import-results.md#count-gatling-checkout-transactions). The default `gatlingGroups: requests` counts individual requests. Set `gatlingGroups: transactions` to count ungrouped requests and the outermost group summaries. The timestamp is the group end and the duration is the cumulative request time. Nested groups do not add another sample. A failed group still counts as a failure even without a child message.

Use either `gatlingGroups` or `gatling-groups`. For an authored Gatling simulation set it on the scenario. For replay, execution settings take precedence over scenario settings. The choice applies to Gatling text and binary reports. In a mixed manifest it affects only Gatling files. Some log versions omit user IDs, so concurrent groups with the same label can share error messages. Preserve request mode when diagnosing a particular failed request. If a timed simulation ends midway through a group, successful children after the final complete group cannot supply a duration for that unfinished group. MiniPerf omits that group. An unfinished group with a failed child has failed already, so it counts as a failed transaction that lasts until its last request. A log with only unfinished groups and no failure fails the import.

## Replay functional LDJSON

Use the [checkout replay example](../examples/performance/functional-replay/replay.yml) with its [saved cases](../examples/performance/functional-replay/cases.ldjson). From the repository root, run the following after building MiniPerf.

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

Open `checkout.xml`. You should see four cases, including a skipped case, a failed assertion and a broken test. The original workload stays offline. A successful import can contain failed tests. Check the report before treating the test as successful.

Select `dataFormat: functional-ldjson` on an `external-results-loader` execution or its scenario. The spelling `data-format` also works. Each UTF-8 line holds a case with `test_suite`, `test_case`, `status`, epoch `start_time` and `duration` in seconds. These names belong to the input report. Keep them exactly as recorded. Omit `errorsFile` since each case carries its own error.

- With `settings.aggregator: functional-consolidator`, the reader keeps skipped cases and millisecond start times. When descendants have a final path component of type `transaction`, the deepest transactions in each branch replace their enclosing case. Repeated names keep their order. The example reports `confirm` in place of `checkout`.
- Run `miniperf -n -o settings.aggregator=consolidator replay.yml` to see the same input as load metrics. This overwrites the example's JUnit file. You get three top-level samples. Skipped rows count toward reader progress only. The reader groups concurrency by `workerID`, truncates start times to whole seconds and removes generated prefixes such as `test_01_`. Codes 200, 400 and 500 represent passed, failed and broken tests respectively. They describe test outcomes and do not establish an HTTP response.

The example disables body capture. If you enable it, a functional reporter receives paths under `event.extras` for nonempty `requestBody`, `responseBody` and `requestCookiesRaw` fields. The reader masks recognized secrets, replaces cookie text with `[REDACTED]` and saves each field to a separate private `.bin` file. Bodies retain up to 65,536 bytes. Replay stops after 1,500 files or 64 MiB per reader. Keep the original file private. It can contain raw credentials.

## End of a Molotov JSON report

The reader buffers an unfinished line while the producer is active. At the end of the run it checks the remaining bytes. These two compatibility exceptions apply by default to existing YAML, including when the reader already polled those bytes and the producer wrote nothing more.

| Final bytes after a valid first sample | Saved samples | CLI outcome |
| --- | --- | --- |
| A second, complete JSON sample without a final newline | Both samples, each counted once | The run can pass. Its configured criteria still apply. |
| A truncated JSON object such as `{"type":` | The valid first sample | The run reports `Invalid molotov JSON result` and exits 1. |

For example, if the two complete transactions took 40 ms and 400 ms, the first case yields two observations and p95 of 400 ms. In the truncated case only the 40 ms observation contributes to the saved distribution. The error remains visible in the run verdict.

## Connection-time criteria during replay

A complete CSV JTL with the optional `Connect` column omitted contributes its samples to the `avg-ct` denominator. Gatling v3 text request records also contribute when their layout supports it, including v3.3 with a user ID and v3.4 onward without one. The v3.10 text layout is unqualified. One omitted value and one measured 40 ms give a 20 ms criterion average. The SDK event carries the original fields, and inspection shows the average connection time as unavailable for that population. An empty cell in a present `Connect` column or an unmeasured connection time from an unqualified input leaves the combined criterion unavailable.
