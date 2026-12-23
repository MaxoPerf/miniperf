# Reading a local run

The artifact directory contains line-delimited JSON files for metrics and errors and a separate JSON file for captured exchanges. A completed line is one record. A metric line describes an observed population for one second, scenario, executor, label, sample kind and outcome. The scenario ID identifies the execution. The scenario reference links it to the project. Two executors can use the same request label.

For managed load runs, [check the capture decision at launch](../site/guides/launch.md#check-a-launch-without-starting-work) before investigating a missing sample.

## From native records to the wire

The k6 reader uses native HTTP duration points. The JMeter reader reads timings, response codes, assertion failures and success flags from JTL. Each adapter associates the native result with a scenario and emits an observation with its elapsed time and verdict. Generated k6 requests and supported JMeter results can also supply a failed exchange. Original-body availability depends on the native format and capture configuration.

For example, consider 19 successful transactions at 10 ms and one HTTP 503 at 800 ms in a single second. The first 19 could come from k6 and the last from JMeter. The writer emits separate rows per executor and scenario. The following is the blended JMeter label row for this illustrative population.

```json
{"schema_version":1,"timestamp":1700000000,"scenario_id":"cart","scenario_ref":"checkout","executor":"jmeter","source_kind":"kpi","label":"GET checkout","sample_kind":"transaction","step_label":"","outcome":"all","count":1,"sum_rt_ms":800,"sumsq_rt_ms":640000,"min_rt_ms":800,"max_rt_ms":800,"rt_hist":{"800":1},"throughput":1,"succ":0,"fail":1,"avg_rt":0.8,"stdev_rt":0,"elapsed":800}
```

The same population also has an outcome-specific row with `outcome: "failed_error_code"`. The writer produces a `COMBINED` label for consumers that need scenario totals. Adding blended rows to outcome rows, or `COMBINED` to its request labels, would count the same work twice. Transaction, request and step populations are independently selectable.

A failed operation can have a measured duration and a known verdict even when its cause is unknown. The blended row includes that failure in `fail`. When every verdict in the bucket is known, the writer can emit the complete `passed` histogram. Filtering by a failure class requires a complete classification in that bucket. A saved report still retains the known part of each class. For example, if three Selenium transactions with the same label in one second record a pass, an assertion failure and a runtime error, the summary counts two failures. One is an assertion failure and one remains unclassified. A sample with an unknown verdict makes the passed-only selection unavailable for its scope.

Local saved reports use the optional `outcome_segments` field from `scenario-kpi@1.1.0` for a partially classified, measured bucket. The blended row keeps numeric `schema_version: 1`. Each embedded segment carries its outcome, count, moments and weighted millisecond histogram. A reader that understands only 1.0.0 can inspect the complete blended result and report the segmented selection as unavailable. Copying that KPI line preserves the denominator and the measured segments together. Fully classified buckets keep the original version 1 rows.

Managed transport uses ordinary version 1 blended and outcome rows. Replaying a saved report for a managed run materializes complete measured outcome populations. A managed transport capture with partial classification needs a current standalone reader. Replaying that capture locally writes the backwards-compatible saved representation. A historical subset that does not cover its outcome can be retained locally. A managed export of that subset reports an explicit error because a v1 transport row denotes the whole outcome.

During inspection, matching blended `succ` and `fail` counts can prove an empty passed population or identify a wholly passed bucket. Inspection can also recover a mixed bucket’s passed histogram by subtracting complete failure histograms when they account for every failure. An exact success count can survive without any retained distribution for those successes. Inspection then shows the count and an unavailable percentile. Runner, label, scenario, tier and time boundaries are kept separate during this check.

A native input that uses the literal label `COMBINED` can represent a standalone population. A named label and a literal `COMBINED` in the same one-second scope collide with the rollup key. The writer rejects that collision.

## Select the input for replay

Use `external-results-loader` to read an existing report. For several completed worker files, [replay one manifest](../site/guides/import-results.md#replay-two-worker-snapshots-together). For a directory where a producer writes a new JMeter CSV, save this as `replay.yaml` and run `miniperf replay.yaml`.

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

Use either `gatlingGroups` or `gatling-groups`. For an authored Gatling simulation set it on the scenario. For replay, execution settings take precedence over scenario settings. The choice applies to Gatling text and binary reports. In a mixed manifest it affects only Gatling files. Some log versions omit user IDs, so concurrent groups with the same label can share error messages. Preserve request mode when diagnosing a particular failed request. If a timed simulation ends midway through a group, successful children after the final complete group cannot supply a duration for that unfinished group. MiniPerf omits that group. An unresolved child failure or a log with only unfinished groups fails the import.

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

## Mixed native and replayed samples

A reporter counts each live sample and each independent retained population once. Influx points identify a transaction by label and second, so matching observations from different executors share one weighted point. An independent retained `COMBINED`-only partition contributes its own interval.

A pending replay row reserves its executor, scenario and second. Other partitions can publish while criteria wait for the complete second. When newly measured and replayed KPI rows share that scope, the local writer records the current runner's existing identity on its measurements and preserves the replayed identity. The optional `runner_id` is cataloged in `scenario-kpi@1.2.0` and `scenario-error@1.1.0`. Absent or null means unpartitioned history. The numeric wire discriminator stays 1. A supervised managed run has one outer runner identity, so complete compatible histograms, counts and moments are merged before forwarding. The writer reports an explicit error for overlapping rows that claim the same runner, ambiguous combined-only and named managed partitions, or managed metrics whose aggregation is unknown. The version 1 timing-unavailable sidecar cannot distinguish independent runners at the same marker identity, so the writer rejects that collision before writing the affected population.

## When results appear

A streaming reader such as k6 publishes completed seconds while the run is active. It keeps two seconds of event time open for out-of-order results. After five seconds without new samples, it can publish its last observed second. If that reader later receives a sample for a second it already published, it counts the sample in the next open second.

A native suite such as Mocha reports after the suite completes. Its cases retain their original event seconds, even when k6 has already published rows for those seconds. Time-window criteria wait until the readers have finished reporting the seconds being evaluated. Consumers should group records by their timestamp and dimensions because parallel executors can append rows in a different order.

### End of a Molotov JSON report

The reader buffers an unfinished line while the producer is active. At the end of the run it checks the remaining bytes. These two compatibility exceptions apply by default to existing YAML, including when the reader already polled those bytes and the producer wrote nothing more.

| Final bytes after a valid first sample | Saved samples | CLI outcome |
| --- | --- | --- |
| A second, complete JSON sample without a final newline | Both samples, each counted once | The run can pass. Its configured criteria still apply. |
| A truncated JSON object such as `{"type":` | The valid first sample | The run reports `Invalid molotov JSON result` and exits 1. |

For example, if the two complete transactions took 40 ms and 400 ms, the first case yields two observations and p95 of 400 ms. In the truncated case only the 40 ms observation contributes to the saved distribution. The error remains visible in the run verdict.

## Connection-time criteria during replay

A complete CSV JTL with the optional `Connect` column omitted contributes its samples to the `avg-ct` denominator. Gatling v3 text request records also contribute when their layout supports it, including v3.3 with a user ID and v3.4 onward without one. The v3.10 text layout is unqualified. One omitted value and one measured 40 ms give a 20 ms criterion average. The SDK event carries the original fields, and inspection shows the average connection time as unavailable for that population. An empty cell in a present `Connect` column or an unmeasured connection time from an unqualified input leaves the combined criterion unavailable.

## Histogram precision

Transaction response times use a three-significant-digit histogram. Each histogram key is the upper equivalent value of its bucket, in milliseconds. Step and request sidecars instead round positive durations to the nearest integer millisecond, with ties rounded to even. The two tiers can therefore have different keys for the same measured duration.

For transaction durations of 10.5, 2048, and 4096 ms, the histogram is `{ "10": 1, "2049": 1, "4099": 1 }`. The raw sum is 6154.5 ms. The transaction wire record's squared sum is 21000302 ms², calculated from the histogram keys. Its average is 2.0515 seconds and its standard deviation is approximately 1.668921 seconds. The corresponding positive step durations use keys 10, 2048, and 4096. Raw local aggregate moments retain the measured durations.

Percentiles from the serialized histogram use the stored upper-equivalent keys. A native producer's own percentile display can use a lower-equivalent value for the same bucket. Historical records retain the histogram they supplied.

## Percentiles and verdicts

The local consolidator tracks 0, 50, 90, 95, 99, 99.9 and 100 percent by default. Set `modules.consolidator.percentiles` to a list to choose the levels, including fractional values such as 37.51. The running consolidator sorts the levels and removes duplicates. The local final-stats log, CSV and XML reports use this list for both the overall population and each request label.

For transaction reports and pass/fail criteria, each level selects the first HDR bucket whose cumulative count reaches that percentage. These surfaces report the bucket’s lower equivalent in seconds. A measured 2048 ms transaction therefore reports 2.048 s at p100, while its saved histogram key is 2049 ms. A failure criterion computes the percentile it names, also when that level is not in the list. An unavailable distribution leaves the criterion unavailable.


The run aggregator keeps counts, sums, squared sums, bounds and millisecond histogram counts. To combine several seconds, executors or runners, merge the frequencies for corresponding latency buckets. Select the first bucket whose cumulative count reaches the desired fraction of the population. For the example above, the merged frequencies are 19 at 10 ms and one at 800 ms. Rank 19 gives p95 of 10 ms. Rank 20 gives p99 of 800 ms. Averaging the two executors’ p95 values would give 405 ms.

Selecting **Passed** in the terminal gives 19 transactions and p99 of 10 ms. The unfiltered run still contains the HTTP 503. With the criterion `fail>0, continue as failed`, the runner completes the work and exits with code 3. A mixed historical result needs enough retained histogram data to establish which timing buckets contain successful samples.

## Saved run verdict

A local run saves its verdict beside the results, and `miniperf inspect` shows it again. Native journeys record `completed`, `criterion_failed` for a failed monitor criterion, `run_error` or `interrupted`.

## Run summary

Every local run that saves results writes `run-summary.json` (schema `run-summary` 1.0.0, mode 0600) into the results folder. `run --executor` writes none. It holds the project, target origin, users, start, duration and every criterion with its status (`ok`, `failed`, `notice`, `no data` or `not checked`) and value. For journeys on the built-in engine it also lists the failed steps: file, line, action, status, elapsed time, subject, expected value unless sensitive, and count. Actions and expected values are saved as written, with `${...}` not filled in. It never holds a value found in a response.

`miniperf inspect` reads it, `--compare` shows the change between two runs and `--html FILE` writes a page. See [why did my run fail](result-diagnosis.md#why-did-my-run-fail).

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

## Run the aggregation example

From a built checkout, run `node examples/extensions/result-aggregator/result-aggregator.mjs`. The example creates two independent workers' observations, merges their distributions with `ResultAggregator.merge`, requests four views with `snapshot`, and evaluates a failure criterion against the complete run. Its 19 fast passes and one slow 503 yield a 10 ms p95 and 1000 ms p99. The assertion-only selection is empty and its two percentiles are null. [Runnable example](../examples/extensions/result-aggregator/result-aggregator.mjs)

## Failure criteria by sample tier

Text rules read `>`, `>=`, `<`, `<=`, `=`, `==` and `!=`, with or without spaces. Quote a label with `'` or `"`; a quoted label may hold `:` and `,`, as in `"p97 of 'Login, step 2'>=500ms"`. A rule may name any percentile from `p0` to `p100`.

A rule whose label never appeared fails a local workload run with exit 3 and names the label. `optional: true` on a mapping rule skips it. A rule with `fail: false`, a run that another rule stopped early and a managed worker only warn, because one worker of several can miss a label. A `hits` rule that a count of zero breaches, such as `hits!=5`, still fails.

String criteria and mappings without a `tier` evaluate transactions. Use a mapping to evaluate requests or steps. For example, a request-only Vegeta workload can fail the run when a checkout request fails.

```yaml
reporting:
  - module: passfail
    criteria:
      - subject: fail
        condition: ">"
        threshold: 0
        tier: request
        label: checkout
        message: Checkout request failed
```

The supported tiers are `transaction`, `step` and `request`. Each rule counts its selected tier once across the matching KPI labels. A `label` selects the recorded KPI label. Execution and scenario criteria also select the scenario ID. The same selection applies to cumulative rules and closed-second windows during a run or replay. Display filters do not change these populations. Locust measures requests only, so a transaction rule, including one without a `tier`, judges each Locust request as its own transaction. A missing tier or missing measurement is unavailable. A measured population with zero matching failures has a failure count of zero.

## Native response codes in saved results

`scenario-kpi@1.5.0` adds optional `response_code_counts` to a blended or outcome row when every sample in that population supplied a native code. Counts sum to the row count. The keys preserve native strings, including non-HTTP JMeter codes, with the same sensitive-text redaction as grouped errors. A successful response may have status 418 when the native client explicitly accepts it.

During replay, `rc503` is zero when a complete distribution contains no 503. It is unavailable when any contributing population lacks a distribution, including historical rows through 1.4 and timing-unavailable sidecars. Independent runner counts add within a selected sample tier. Grouped errors alone cannot establish the codes of successful samples.

### Local consolidator labels and ramp-up

The local performance consolidator applies case-sensitive `ignore-labels` prefixes before grouping transaction samples. The default prefix is `ignore`. An empty list retains every prefix. `generalize-labels` sets the per-reader label limit (default 500). Labels become eligible for fuzzy matching as the number of distinct labels approaches that limit. For a single CSV JTL input, the reader chooses representatives in released interval order and preserves the file order within each second. A reader starts with a 1 MiB read budget and adapts it to the input. A later batch cannot rename a group whose interval already closed, even when both batches came from one existing file. Raw reporter events retain their file order. Set it to zero to preserve distinct names. Steps, request-tier data and raw SDK reporter events keep their own labels.

Set `settings.ramp-up-exclude: true` to omit the ramp from cumulative transaction summaries and unwindowed criteria on native JMeter and external results. The window starts at the first included transaction second and uses the longest configured execution ramp. Per-second criteria and saved interval rows include the ramp. Inspecting the complete artifact directory restores the cumulative window from its effective configuration. For standalone LDJSON replay, specify the same ramp and exclusion setting in the replay configuration. Saved labels have already been consolidated.

## Compare outcome rates in the SDK

Give `snapshotWindow` the same start and end for each outcome. The window includes the starting second and excludes the ending second. Both bounds are Unix milliseconds aligned to whole seconds. A four-second window containing one pass and one failure has 0.5 transactions per second overall and 0.25 passed transactions per second, even when two seconds were quiet.

```js
import {ResultAggregator} from '@maxoperf/miniperf';

const results = new ResultAggregator();
const scope = {scenarioId: 'cart', scenarioRef: 'checkout', executor: 'jmeter',
  sampleKind: 'transaction', label: 'pay'};
results.add({...scope, timestampMs: 1000, elapsedMs: 10, outcome: 'passed'});
results.add({...scope, timestampMs: 4000, elapsedMs: 500, outcome: 'failed_assertion'});
for (const outcome of ['all', 'passed', 'failed_assertion']) {
  const view = results.snapshotWindow({fromMs: 1000, toMs: 5000, outcome});
  console.log(outcome, view.samplesPerSecond, view.p95Ms);
}
```

An empty selection returns a zero rate. A historical report missing the requested outcome breakdown returns `null` for the rate. Read `selectionUnavailable` before using a filtered rate in a threshold.
