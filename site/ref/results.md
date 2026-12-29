# Results and exit codes

Use the run exit code to gate CI. Use `miniperf inspect` to investigate saved measurements. A successful inspection can describe a failed run. A completed load run can include failed samples unless a criterion or the executor makes them fatal.

## Save and inspect a run

Choose a fresh output directory for each invocation. The first pair of commands uses a load configuration with `execution` and `scenarios`. The second pair uses a versioned journey project with steps.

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

<!-- file: project.yaml -->
```yaml
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8787/?item=atlas
```

```sh
miniperf -o settings.artifactsDir=load-results load.yaml
miniperf inspect load-results --tier=request --filter=all --plain

miniperf run project.yaml --output journey-results
miniperf inspect journey-results --tier=step --filter=failed_assertion > assertions.json
```

| Run type | Output location and defaults |
| --- | --- |
| Load, functional executor or replay | `settings.artifactsDir` resolves from the working directory. Default local time pattern is `%Y-%m-%d_%H-%M-%S.%f`. The log prints the resolved directory. |
| Versioned journey | `.miniperf/results/<uuid>` beside the project, or `--output DIR`. Use `--json` for the completion report, including users, completed iterations, failures and directory. |
| Steps test rows | Every transaction, step and request row of a steps test carries `concurrency` (users running now, summed over cores), `bytes` (received body, decoded) and `avg_ct` (connect time in seconds, `0` when the connection was already open). A step or transaction reports the sum of its requests. Error rows carry a cause of at most 500 characters, such as `Status 200, expected 201`, `Text "welcome" not found`, `connect ECONNREFUSED` or `Element not found: #buy`. |
| Hosted or managed | Check the assigned runner and saved report. A detached launch can return before the remote test completes. Provider summaries alone cannot reconstruct local one-second observations. |

## Read a failure and compare runs

A local run prints each failed step with its file, line, request and cause, then a table of every criterion with its value. Under 20 samples the summary leaves out percentiles. JSON always has them. It also saves `run-summary.json` in the results folder.

```sh
miniperf inspect                    # the run that ended last from this folder
miniperf inspect --compare          # change from the run before
miniperf inspect --html report.html # one page that opens offline
```

Response values are printed only by a local run outside CI. Saved summaries and reports never hold them. See [why did my run fail](../../docs/result-diagnosis.md#why-did-my-run-fail) for a complete file and its output.

## Inspect AI decisions

With [AI flow control](journey.md#ai-flow-control), pass the run’s `.ai.ldjson` file to `miniperf inspect FILE.ai.ldjson --plain` or `--json`. During a local run, use `--plain` for terminal receipts or `--progress --json` for `runtimeReceipt` events on standard error and a final result on standard output.

Match the run, source path, user, iteration, loop, visit and attempt. A `decision` records the observation ID, outcome, AI time in milliseconds and a typed value on success. A `terminal` closes the visit with the final outcome, body count and skipped paths. A passed `false` is an answer. Missing completion, failure and unknown charge each have different meanings. A charge marked `unknown` cannot be assumed free.

Provider calls and host messages are outside application request counts and timing. Authored HTTP refreshes are measured requests. Check [reason codes and recovery](../../docs/errors.md#ai-flow-control) before repeating a write.

## Replay a recorded run offline

The bundled checkout example contains 20 real JMeter samples from a loopback service. Every response was HTTP 200. The last response said `pending`, so its content assertion failed after 186 ms. From the repository root, replay the file into a fresh output directory and inspect the same run twice.

<!-- file: examples/performance/checkout/run.yml -->
```yaml
# Catch a checkout failure hidden behind HTTP 200
# The external results loader reads checkout.jtl. The passfail rule marks the run
# failed if any sample fails and lets processing continue.
execution:
  - executor: external-results-loader
    scenario: checkout
    data-file: checkout.jtl
scenarios:
  checkout: {}
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```sh
miniperf -n -o settings.artifacts-dir=./checkout-results examples/performance/checkout/run.yml
miniperf inspect ./checkout-results --plain --filter=passed
miniperf inspect ./checkout-results --plain --filter=failed_assertion
```

The first command returns exit code 3 because the YAML requires zero failures. The two inspections show 19 passed transactions with p95 of 44 ms and one failed assertion with p95 of 186 ms. Open `miniperf inspect ./checkout-results` in a terminal to compare the same populations interactively. [Source JTL](../../examples/performance/checkout/checkout.jtl) · [Failure criterion](../../examples/performance/checkout/run.yml)

## Artifact lookup

LDJSON contains one UTF-8 JSON object per line. Keep each run together, including companion files. Some writers allocate numbered names such as `maxoperf-kpis.1.ldjson` when a file exists. Inspection rejects multiple local KPI streams in one directory.

| File or pattern | Contents and availability |
| --- | --- |
| `maxoperf-kpis.ldjson` | Measured populations grouped by second, runner when present, scenario ID and reference, executor, label, sample kind, step label and outcome. Used by loads and journeys. |
| `journey-outcomes.jsonl` | Built-in journey diagnostics. MiniPerf creates this file only when it reports a `skipped`, `timed_out` or `uncertain` action. |
| `maxoperf-errors.ldjson` | Grouped failure counts and identities, including code, message and error type. An empty file is valid. |
| `miniperf-untimed.ldjson` | Local counts without measured timing. Required when the KPI stream contains untimed markers. Missing time is never a measured zero. |
| `miniperf-run-id.json`, `miniperf-verdict.json` | Local load invocation identity and final status, reason, exit code and SHA-256 stream hashes. A criterion verdict includes the one-based rule and optional execution number. |
| `miniperf-criteria.json` | The outcome of every pass or fail rule: rule number, optional execution number, generated rule text, outcome (`breached`, `ok`, `no-data`, `skipped`), measured value, limit and the rule as written. Never holds a rule's `message`. Written beside the verdict file with the same numeric suffix. |
| `maxoperf-scenarios.json` | Scenario manifest. Managed per-scenario streams insert the declared stem before `.ldjson`, for example `maxoperf-kpis.01-scn-0123456789.ldjson`. Keep all declared streams. |
| `maxoperf-error-bodies.<id>.json` | Representative failed exchanges in the historical transaction scope. Can contain an empty list. |
| `miniperf-scoped-error-bodies.v1.<id>.json` | Request, step or step-qualified exchanges. Keep the matching historical snapshot even when empty. |
| `merged.yml`, `merged.json`, `effective.yml`, `effective.json` | Redacted load configuration snapshots. The effective version includes resolved settings. Inspection reads `effective.json` to restore ramp exclusion. |
| `miniperf.log`, native executor files | Load diagnostics and any executor-specific output such as stdout, stderr, JTL or simulation logs. Native files can include sensitive content. |
| `control-<runId>/` | Local control revision state when file-backed live controls persist changes. |
| `provider-aggregate.json`, `provider-errors.json` | Redacted reports when a hosted provider returns final results. |
| `<runId>.ai.ldjson` | Journey runtime AI receipts when generated. Treat author-supplied step and scenario names as private. |
| `project.revision`, `apm-trace-applied.jsonl` | Revision pin for an uploadable journey run and trace confirmation for an instrumented managed run, respectively. |
| `trace.zip`, `network.har`, `*.webm` | Optional browser recordings under the journey directory. Availability depends on recording settings and successful browser finalization. |

A verified local verdict needs matching identity records and hashes of the KPI, error and any untimed streams. Missing, damaged or mismatched verdict metadata yields `run_verdict.status: unavailable`. Journey output and per-scenario managed streams can supply metrics without that local load verdict. Inspect the original process outcome or hosted run status in that case.

Inspection allows 64 MiB each across KPI, error and untimed files, 1 MiB for the manifest and 193 MiB across exchange snapshots. It rejects incomplete lines, duplicate populations, conflicting identities, undeclared streams and missing required companions. Wait for writers to finish before copying a report.

## Native journey outcomes

Compare the [plan JSON](docs-schema-fields.html#journey-plan) with the [run JSON](docs-schema-fields.html#journey-run-result) for `--json` output. Check [error codes](docs-errors.html) before repeating an interrupted action.

Use [the counter example](../../site/guides/loop-items.md#keep-a-counter-after-a-loop) to compare saved events with the `journeyOutcome` messages on stderr from `--progress --json`. A skipped branch adds no measured work. A timeout or uncertain action still contributes to `failed_error_code`. Check the error file for `TIMED_OUT` or `UNCERTAIN`. Confirm any possible side effect with the target owner before retrying. [Event positions and tiers](docs-journey-internals.html#journey-outcomes) help distinguish nested events for the same action.

## Filters and output formats

| Option | Selection |
| --- | --- |
| `--tier=transaction` | Default. A transaction, case or operation as measured by its adapter. |
| `--tier=step` | Individual steps. For journeys the enclosing transaction occupies `label` and the step name occupies `step_label`. |
| `--tier=request` | Individual request samples emitted by the executor. A request-only run can show zero transactions. |
| `--filter=all` | Default blended population, including unclassified outcomes. |
| `--filter=passed` | Successful samples. `--exclude-failed-transactions` is an alternative spelling for the passed filter during inspection. |
| `--filter=failed_error_code` | Failures classified as errors, including action failures. A response code alone does not determine the verdict. |
| `--filter=failed_assertion` | Failed checks, including checks on a successful HTTP response. |
| `--show-evidence` | Include retained exchanges matching the selection. Hidden by default. |
| `--plain` | Print the original verdict, totals and scenario summaries. Requested evidence follows as one JSON object per line. |

Supply one tier and one outcome filter. Without `--plain`, interactive input and output open the terminal. Redirection or a pipe returns JSON with `schema_version`, `filter`, `run_verdict`, `summary` and `evidence_retained`. Explicit selection adds `tier`. Requesting evidence adds `evidence`. A retained snapshot can have no matching exchanges.

In the terminal use `t` for tier, `f` for outcome, `w` for whole run, latest second or last 30 seconds, and `,` or `.` for adjacent observed seconds. Select a scenario with the arrow keys. Press Tab for individual labels and use the arrows to select one. Escape closes details, then returns to the scenario. Press `a` to explain the scope, `e` to open exchange details, `r` for the next sample and `?` for help. Display choices leave saved rows and criteria unchanged.

## Aggregation and units

| Field or option | Meaning |
| --- | --- |
| `timestamp`, `count`, `succ`, `fail` | Epoch second and population counts. Group by event time because parallel writers can append out of order. |
| `sum_rt_ms`, `sumsq_rt_ms`, `min_rt_ms`, `max_rt_ms`, `rt_hist` | Millisecond moments, bounds and frequency bins. The squared sum uses ms². `avg_rt` and `stdev_rt` use seconds. |
| `Latency`, `avg_lt` | For [built-in HTTP requests](../../site/guides/protocols.md#retry-a-busy-http-endpoint), mean time waiting for headers in milliseconds and seconds respectively. Each request sums all hops and attempts, excluding retry delays and body reads. A failed request that got no answer has no latency and is left out of the mean, and `latency_count` is the number of requests behind it. A row where a passed request has no latency omits the mean. |
| `response_code_counts` | Optional complete distribution of native code strings. An absent code in a complete map has count zero. A missing map leaves code criteria unavailable. |
| `summary.count`, `knownFailures`, `unknownVerdicts`, `unclassified` | Inspect the total, established failures, unknown verdicts and incomplete outcome classification separately. |
| `selectionUnavailable`, `timingAvailable` | Distinguish an unavailable subset from a measured empty subset. A count can survive without a usable distribution. Missing percentiles are null. |
| `p95Ms`, `p99Ms`, `avgRtSeconds` | Inspection uses milliseconds for percentiles and seconds for average response time. |
| `settings.aggregator` | Default `consolidator`. Use `functional-consolidator` for supported functional case reports that preserve skipped tests. |
| `modules.consolidator.ignore-labels` | Case-sensitive transaction prefixes, default `[ignore]`. Use `[]` to retain every prefix. |
| `modules.consolidator.generalize-labels` | Per-reader fuzzy grouping limit, default 500. Use 0 to preserve distinct names. Steps and requests retain their labels. |
| `settings.rampUpExclude` | Off by default. With the performance consolidator, exclude the longest configured ramp from cumulative transaction summaries and unwindowed transaction criteria. Saved intervals and windowed rules still include it. |
| `modules.consolidator.percentiles` | Numeric levels from 0 to 100, sorted and deduplicated. Defaults are 0, 50, 90, 95, 99, 99.9 and 100. |

Count either the `COMBINED` rollup or its component labels. Likewise choose the blended `all` row or a complete breakdown by outcome. Summing both doubles the work. Keep tiers separate. Partially classified local buckets can retain measured subsets in `outcome_segments`. Historical inputs sometimes lack enough information to recover a requested subset.

Merge histogram frequencies across time or workers before looking up the first bucket reaching the desired cumulative percentage. Averaging worker percentiles loses the population weights. Transaction histograms store upper equivalents with three significant digits. Native transaction criteria and final reports use lower equivalents, so a saved 2049 ms bucket can compare as 2.048 seconds. Request and step timings round to integer milliseconds with ties to even.

## Pass/fail rules

Load configurations accept a `criteria` list on a `passfail` module in `services` or `reporting` for the whole run. Execution and scenario `criteria` select the scenario ID. Give independent executions distinct IDs. Global rules are ordered services first, then reporting. Within an execution, execution rules precede scenario rules. A matching condition triggers the action, so express the **violation** you want to detect.

```yaml
reporting:
  - module: passfail
    criteria:
      - 'Slow transactions: p99.5>=750ms, continue as failed'  # Any percentile works.
      - "p97 of 'Login, step 2'>1s"  # A quoted label may hold : and ,.
      - 'fail>5% for 10s, stop as failed'  # Transaction failures in each second.
      - subject: rc5??
        tier: request  # Match native codes on the request population.
        label: checkout
        condition: ">="
        threshold: 1
        logic: within
        timeframe: 30s
        stop: false  # Finish collecting measurements.
        fail: true
        message: Checkout returned a server error
```

The string form always uses transactions. It reads `>`, `>=`, `<`, `<=`, `=`, `==` and `!=`, with or without spaces. Put a label with punctuation or comparison characters in `'` or `"`. Quote the whole expression in YAML, especially when adding a message.

```text
[message: ]subject[ of label]operator threshold[ for|within|over duration][, stop|continue[ as failed|non-failed]]
```

| Mapping key | Accepted values and defaults |
| --- | --- |
| `subject` | Required metric from the table below. Names are case-sensitive. Custom criterion classes are unsupported. |
| `condition` | Required comparison. Use `=`, `==`, `!=`, `<`, `<=`, `>` or `>=`. Quote `"!="` in YAML. |
| `threshold` | Required nonnegative number or unit-bearing string. Use `%` only with success, failure and response-code counts. |
| `tier`, `label` | Default `transaction` and all labels. Use `step` or `request` for other populations. A label matches the exact KPI label. |
| `logic`, `timeframe` | Defaults `for` and 0. Timeframe must resolve to whole seconds. A missing or zero timeframe evaluates once at completion. |
| `stop`, `fail` | Boolean, both true by default. `continue` sets stop false. `as non-failed` sets fail false. A continuing failure still fails at completion. |
| `optional` | Mapping only, false by default. `true` skips the rule when its label never appeared. |
| `message` | Optional diagnostic text. The saved verdict identifies rule positions without copying this text. |

| Subject | Threshold and measurement |
| --- | --- |
| `avg-rt`, `avg-lt`, `avg-ct`, `stdev-rt` | Mean response time, latency, connect time and response-time standard deviation. Bare times use seconds. Use `ms`, `s`, `m`, `h`, `d` or compounds such as `1m30s`. |
| `p0` through `p100` | Response-time percentile, including fractions such as `p99.5`. MiniPerf computes every level that a rule names. |
| `throughput` | Samples per second of the tier, as a number or a rate such as `20/s`. It counts transactions unless you set `tier: request`. In a steps file each iteration of a scenario is a transaction too, unless all its top-level steps are named transactions. In a time window, a second without samples counts as zero after the first sample. It is judged when the next sample arrives, so a rule cannot stop a run while no sample arrives at all, and seconds after the last sample do not count. Without a window it is the average of the whole run, ramp-up included, so a slow ramp can fail `throughput<20/s`. |
| `concurrency` | Running users or workers. In a steps file without a time window it is the peak of the run. A workload file uses the latest reading and also accepts `concurr`. |
| `hits`, `bytes` | Sample count or measured bytes. Byte units are case-insensitive. `b` means bytes, `k`, `kb`, `kib` multiply by 1024, and `m`, `mb`, `mib` by 1048576. |
| `succ`, `success`, `successes`, `fail`, `failure`, `failures` | Count or percentage of the selected population. Unknown verdicts make these comparisons unavailable. |
| `rc503`, `rc5??`, `rc4*` | Count or percentage matching a whole native code. `?` matches one character and `*` any sequence. Use mappings for bracket classes such as `rc[45]??`. Codes can represent test verdicts on non-HTTP inputs. Gatling reports no code for a passed request, see [incomplete codes](#incomplete-response-codes). |

### Missing labels

A rule whose label never appeared fails a local workload run with exit 3. The message names the label and up to five labels that were measured. Add `optional: true` when the label may be absent, such as an error page. A rule with `fail: false`, a run that another rule stopped early and a managed worker only warn.

### Incomplete response codes

Some tools name the code of a failed request only. Gatling is one of them. MiniPerf then knows the least number of matches, and every request without a code could be one more. It judges the rule when that range gives one answer and never guesses a code. `rc404>0` is breached as soon as one 404 is known. `rc2??>0` stays without data on Gatling. To check passed requests there, use `succ` or `fail`.

A rule that had samples but could not be judged is reported as without data, and a workload run prints a warning that names the rule. For a rule with a time window, one second that could not be judged is enough. A workload run does not fail on it. A native journey prints no warning. It fails on such a rule when the rule has no time window and can fail the run. For a tool that reports no codes at all, `rc500>5` is judged as not breached while five or fewer requests were made, because more matches are impossible. That does not prove that no request got a 500. Saved rows leave out incomplete codes, so a replay reports a code rule as without data where the live run could judge it.

## Evaluation windows and missing data

| Window | Evaluation |
| --- | --- |
| No timeframe | Evaluate the aggregate once during finalization. A stop action cannot end the run early. |
| `for 5s` | Require the condition to persist over five seconds. A measured false comparison resets the streak. A missing label adds no point. An observed population with an unavailable metric breaks the streak. |
| `within 5s` | Compare the trailing window starting at the first available point, including a partial window. |
| `over 5s` | Compare the trailing window when retained points span five seconds, counting both endpoints. |

For `within` and `over`, MiniPerf sums per-second hits and absolute success, failure and matching-code counts. It averages other available per-second values, including percentages, percentiles and bytes. A windowed p95 therefore differs from the cumulative histogram percentile. Rules use closed seconds, which may arrive late during replay or after a native suite finishes. Triggered rules stay triggered.

To require exactly five samples, use `{subject: hits, condition: "!=", threshold: 5, stop: false}`. The equivalent workload shorthand is `'hits!=5, continue as failed'`. A final `hits !=` check counts an empty selection as zero, so a missing label breaches `hits != 5` even with `optional: true`. Scope the rule to a label to exclude warm-up.

Other workload comparisons and windowed checks keep empty populations unavailable, including `hits<1` on an absent tier. A label that stays unavailable to the end fails as described above. A replayed CSV JTL without a Connect column can count samples in the connect-time criterion denominator while inspection still reports the measurement unavailable. A missing cell in an existing column has different semantics.

These rules apply to the load runner and compatible replay inputs. Native journeys have a smaller set of [cumulative transaction rules](ref-journey.html#check-a-latency-budget-after-warm-up) that require evidence. Keep step assertions for individual responses. Hosted providers that evaluate uploaded criteria own their thresholds. Local criteria require per-second observations and cannot evaluate a provider summary alone.

## Evidence and exported reports

Supported local load adapters capture failed exchanges by default. Set `settings.captureErrorBodies: false` to disable capture without changing counters or criteria. If omitted, `settings.env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE` enables capture when absent or set to `1`. Managed workers follow their assignment.

The local store keeps first, last and up to five recent samples per runner, scenario, label ID, error key, tier and step label. Roles can refer to the same exchange. Limits are 500 keys, 64 MiB of retained sample data, 65536 bytes per body, 16384 bytes for headers, 8192 bytes for URLs and 2048 bytes for error messages. Check `body_encoding`, `body_bytes` and `body_truncated`. Streamed or missing bodies may be unavailable. Redaction cannot guarantee that native logs or recordings are safe to share.

| Reporter | Output |
| --- | --- |
| `console`, `final-stats` | Standard load reporting defaults. `-n` skips the standard configuration layers. Configure reporters explicitly when required. |
| `final-stats` | Set `dump-csv` or `dump-xml` to a project-relative or absolute path for aggregate exports. |
| `junit-xml` | Defaults to `xunit.xml` in the artifact directory, adding a numeric suffix on collision. Set `filename` to override. `data-source` accepts `sample-labels` (default, transaction labels) or `pass-fail` (criteria). The default uses individual functional cases when available. `dataSource: pass-fail` always selects criteria. Cases without a duration omit `time`. Unknown functional outcomes produce errors. For load tests, a confirmed failure with no category produces an error and an explicit assertion produces a failure. A label with unavailable verdicts and no known failures is marked skipped. |
| `influxdb-reporter` | Sends configured time-series points to InfluxDB. Retain the local files for inspection. |

## Results for a host platform

A service that runs MiniPerf and stores the results itself can set two environment variables. Local runs do not need them.

| Variable | Meaning |
| --- | --- |
| `MINIPERF_RESULT_PROFILE` | Set it to `platform` for complete results. Unset or empty means off. Any other value stops the run with an error. |
| `MINIPERF_REDACT_ENV` | Comma-separated names of environment variables whose values are secret. Each value is written as `********`. Unset or empty variables add nothing. |

With `MINIPERF_RESULT_PROFILE=platform`:

- Every sample carries users, bytes, latency and connect time. A value that the engine cannot measure for that sample is `0`. An engine that does measure it leaves it out of a passed, answered sample when the value is missing. When an engine reports no users, samples count one user for the first 10 seconds and carry none after that.
- Every failed transaction carries an error row.
- Test cases are named by their plain names, without the file or class prefix.
- URL paths stay readable. Query values and credentials in addresses stay masked.
- A failed test case is a result, so it does not fail the run by itself. Pass or fail rules still do.

[What each executor measures](../../docs/executors.md#what-each-executor-measures) lists the differences between executors.

### Hidden values

A value named in `MINIPERF_REDACT_ENV`, short or long (a 64 KiB key or JSON document too), is found however it is spelled, one character at a time: as written, percent-encoded with any set of characters, with `+` for a space, with JSON escapes (up to four times over, as in a JSON answer inside a log line, or twice when that text is then percent-encoded), or with XML entities. Results, evidence and saved failed exchanges are masked. The files that `jmeter`, `k6`, `locust`, `molotov`, `ab`, `siege`, `tsung`, `gatling` and `grinder` leave in the artifacts directory are masked after the engine ends. With the profile on, names and messages from test frameworks are masked too.

A value that the test itself transforms is not found. This includes base64, a hash, encryption and compression. Files that other executors or your own programs write are not rewritten, and a process that is killed can leave them unmasked. Treat native logs and recordings as sensitive.

### Criteria results file

A run with pass or fail rules writes `miniperf-criteria.json` beside `miniperf-verdict.json`, with the same numeric suffix. It does not need the profile. Its [schema](../../docs/schema-fields.md#criteria-results) is `criteria-results` version `1.0.0`.

```json
{
  "schema_version": "1.0.0",
  "criteria": [
    {"rule": 1, "execution": 1, "text": "p95 of Home >= 1ms", "label": "Home",
     "outcome": "breached", "fail": true, "actual": 0.042, "unit": "s", "threshold": 0.001}
  ]
}
```

| Field | Meaning |
| --- | --- |
| `rule`, `execution` | One-based rule number, and the execution number for a rule on one execution. |
| `text`, `label` | The rule as MiniPerf reads it, at most 200 characters after masking, and its label. The rule's `message` is never saved. |
| `outcome` | `breached`, `ok`, `no-data` or `skipped`. A rule that the run did not judge, because it ended with an error or was interrupted, is `skipped`. |
| `fail` | Whether a breach fails the run. |
| `actual`, `threshold`, `unit` | The measured value, or `null`, and the limit, both in `s`, `%`, `bytes` or `count`. |
| `written` | The rule as it stood in the file. |

## Exit codes and verdicts

| Exit | Interpretation |
| --- | --- |
| 0 | Run completed, or a non-failing criterion stopped it. A successful inspection also returns 0 regardless of the original outcome. |
| 1 | Run, configuration, executor, journey or inspection error. A local load keyboard interrupt records `interrupted` with reason `interrupt`. |
| 2 | CLI argument error classified by the top-level option parser. Subcommand validation can instead return 1. |
| 3 | A load, journey or monitor criterion failed. The saved reason is `criterion_failed`. |
| 4 | `miniperf ci --frozen` found a missing or outdated lock and sent no traffic. `miniperf run --frozen` returns 1 for the same problem. |
| 130 | A second interrupt forced a run to stop, or SIGINT ended an interactive inspection of saved results. |
| 143 | SIGTERM ended an interactive inspection of saved results. |

A terminated load can retain partial measurements with `status: interrupted`, `reason: termination`, `signal: SIGTERM` and a null saved exit code. For automation, record the run process result separately and check the requested tier has samples before interpreting a zero failure count.

## Failed requests in managed journeys

For a frozen journey, on one core or on several, MaxoPerf can collect failed explicit HTTP steps when the test enables capture and the selected image is certified for journey evidence. Browser navigation and page subrequests are outside this scope. Check the request tier for the final response after retries and redirects. A failed assertion on HTTP 200 keeps status 200.

A reviewed run keeps the short form: the worker omits URLs and headers, masks request bodies and keeps only approved response status fields or a standard HTTP error phrase. A redaction marker means the original content was withheld. An empty body and a failure before any response are different cases. The CLI cannot grant itself access by changing the uploaded YAML. A reviewed run whose file cannot give that short form is refused.

A run that a platform started keeps the full exchange of each failed HTTP request, and of each request of a page in a browser step that fails with a status of 400 or more or gets no answer. A page request that fails does not fail its step. Nothing in the file switches this off, not labels with references, control steps, hooks, tools, plugins or AI steps. The file shows the address, method, request and response headers, request and response bodies and the status. Every known secret is hidden in its plain, URL-encoded, JSON-escaped and base64 spelling, then the usual masks apply: tokens, `Authorization`, cookies, and password fields. A header whose name says it is secret shows `[REDACTED]`. A body is masked and then cut at 64 KiB, and the file says that it was cut. A binary body shows its size and no content. A request that got no response keeps its address, headers and body. When the same failure repeats, a load generator thread keeps the first ten and then one each second, so a target that always fails does not slow the load.

The short form excludes AI runtime, shared workers, data files, secrets, environment bindings, tunnels and tools. Load capture has a separate image requirement. For local portable Gatling, query parameters, CSV and correlated inputs also limit what can be retained.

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

## Journey outcomes

For native TypeScript execution, `journey-outcome` version `1.0.0` records exceptions to ordinary completion. The SDK calls `onJourneyOutcome` once per event. With `run --progress --json`, stderr wraps the event in `journeyOutcome`. Read the same records directly from `journey-outcomes.jsonl` after completion or rejection. The file follows the numeric suffix of its KPI file if the directory already contains a run. External reports exclude this diagnostic stream.

`execution` counts from zero in the selected execution list. User and iteration IDs start at one. `position` uses one-based indexes in the expanded step tree, including branch names. The implicit transaction uses `root`. Loop visits share a position. A skipped branch, an empty loop or the unvisited remainder of a failed list contributes one skip per nested action and tier. A skipped request therefore has both step and request records. MiniPerf never evaluates skipped inputs or guesses how many iterations would have run.

Timed out and uncertain actions still count as failures in each enclosing measured tier. A selector wait can time out before a click. If the driver loses the reply after accepting the click, MiniPerf records uncertainty instead. An AI assertion can also be uncertain when the evidence is inconclusive. Use its runtime receipt to distinguish that case from lost delivery. Inspect the target before replaying a mutation.

Transaction, step and request samples describe overlapping work. The first step of a virtual user starts the browser, and that time counts toward no step or transaction. Adding the three elapsed times double counts nested actions. The writer finalizes results during cleanup. AI decisions can also produce a separate receipt file. Read [result semantics](../../docs/results.md) before comparing populations.

[The report reader](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/local-report.ts) reconciles local counts and removes raw messages from the external summary. [Project exchange](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/exchange.ts) handles source bundles separately. [Cloud commands](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/cloud.ts) use explicit previews and reviewed digests. A report upload associates external observations with a revision. It cannot certify which code ran. See [the MaxoPerf walkthrough](../guides/exchange.md#exchange-projects-with-maxoperf) for conflict recovery.
