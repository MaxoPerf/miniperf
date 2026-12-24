# Services, monitors and reporters

Use this reference for workload files with an `execution` list. A service prepares or monitors the run. An aggregator combines samples. A reporter displays results, writes a file or sends data to another system. Provisioning selects where the workload runs. Native journey files use a separate `version: 1` grammar with steps, tools and hooks.

## Select modules and understand defaults

| YAML location | Selection | Bundled default |
| --- | --- | --- |
| `services` | List of names or mappings with `module` and per-run options | `monitoring` with local metrics |
| `reporting` | List of names or mappings with `module` and report options | `final-stats`, `console` |
| `settings.aggregator` | One module name | `consolidator` |
| `provisioning` | One provider name | `local` |
| `modules` | Settings keyed by the configured module name | Built-in class mappings and module defaults below |

Lists normally append to inherited lists. Prefix a key with `~` to replace it. The CLI flag `-n` skips system defaults, so declare everything you need when using it. Use duration suffixes such as `100ms`, `1s` and `2m`. Numeric durations count seconds. The session check interval defaults to `100ms` and is configurable through `settings.checkInterval`.

For a local example, save this as `reports.yaml`. The commands below create one JMeter CSV sample. The `external-results-loader` executor replays it without contacting a server.

<!-- file: reports.yaml -->
```yaml
settings:
  artifactsDir: results
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 95, 99]  # Percentile ranks, not durations.
  console:
    disable: true
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
    scenario: {}
reporting:
  - module: final-stats
    dump-csv: summary.csv
  - module: passfail
    criteria: ["fail>0, continue as failed"]
  - module: junit-xml
    data-source: pass-fail  # One case per criterion.
    filename: checks.xml
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf -n reports.yaml
```

Expect a passing run, `summary.csv` and `checks.xml`. Change the final CSV field to `false` and rerun MiniPerf. The criterion fails and the CLI exits with code 3.

## Service settings

Use a service entry for options marked **Entry**. Put **Module** options under `modules.<name>`. Unless listed as a bundled default, each service needs explicit selection.

| Service | Purpose and configuration | Defaults and limits |
| --- | --- | --- |
| `shellexec` | Run trusted shell commands at `prepare`, `startup`, `check`, `shutdown` or `post-process`. **Entry** accepts a command string, a mapping with `command`, or a list per stage. Task options are `cwd`, `env`, `out`, `err`, `background` and `ignore-failure`. **Module** supplies `default-cwd` and `env`. | Explicit local configuration required. Foreground execution and failure propagation by default. Working directory defaults to the project. Set `cwd: artifacts-dir` to work in the artifacts directory. Background output goes to separate files by default. Commands read `MINIPERF_ARTIFACTS_DIR`. `shutdown` and `post-process` commands also read `MINIPERF_EXIT_CODE` and `MINIPERF_STOPPING_REASON`. A check command can run repeatedly. |
| `unpacker` | Extract ZIP archives during preparation. **Entry** lists `files`, including local paths and HTTP(S) URLs. Exact matching configuration values become archive basenames without the ZIP extension. | Local by default. Downloads time out after 30s. Per invocation, at most 256 archives, 100,000 entries, 2 GiB input and 2 GiB expanded. Rejects unsafe paths, symlinks, duplicate files and file collisions. |
| `pip-install` | Prepare Python dependencies. **Entry** lists `packages` as requirements, wheel paths or name/version mappings. Entry `temp` overrides module `temp`. | Explicit local config. Uses `python3` on POSIX and `python` on Windows. Temporary by default, with versioned packages under artifacts. Set `temp: false` for reuse under `~/.miniperf/python-packages`. Missing pip or inventory failure stops preparation. A failed pip install warns and continues. Use pip's own offline settings. |
| `install-checker` | Verify tools before a run. **Module** accepts `include` and `exclude` as lists or comma-separated names, plus `offline`. Configure each tool in its own module. | Checks all registered installers by default. Exclusions win. Select a configured alias by its own name to check its path and cache. Built-ins are `vegeta`, `k6`, `jmeter`, `java`, `mocha`, `newman`, `pytest`, `robot`, `locust` and `molotov`. Downloads may occur unless disabled. Unknown selections, an empty selection or failed checks fail preparation. **Success exits without starting the workload.** |
| `virtual-display` | Start Xvfb and set `DISPLAY` for child processes. **Entry** accepts `width` and `height`. **Module** sets executable `path`. | `Xvfb`, 1024 × 768, depth 24, automatic display number, no TCP listener. One owner per process. Windows warns and continues without a display. |
| `android-emulator` | Launch an existing Android virtual device. **Module** requires `avd` and accepts `path` and `timeout`. Probes available AVDs and waits for ADB boot completion. | Defaults to `$ANDROID_HOME/tools/emulator` and 30s. Uses SDK platform tools or ADB on PATH. Exports the selected serial, restores the environment and stops its child on cleanup. A real AVD boot remains unverified. |
| `appium` | Start a local Appium 1.x listener. **Module** sets `path`, `addr`, `port` and `timeout`. | Defaults to `appium`, loopback `127.0.0.1` only, port 4723 and 30s, maximum 120s. Requires `/wd/hub/status`. Install the server, driver and device separately. Appium 2 and 3 are unverified. |
| `jmx-rampup` | Apply authenticated local controller targets to JMeter processes. **Module** sets `enabled`, `rampup_addr`, `rampup_port` and `rampup_pass`. | Disabled by default. Loopback only, localhost port 6000. Replace the built-in shared key before use. Polls every 500ms. The thread group must consume `BM_CTG_TargetLevel`. Fixed thread counts stay fixed. Peer errors stop polling and appear in `rampup.err`. |
| `monitoring` | Collect system or remote metrics. Configure source lists on the entry. | See the source table below. |
| `passfail` | Evaluate criteria against the same results used for reports. | Also selectable under `reporting`. See the criteria section. |

## Monitoring sources

[Browse YAML examples for every monitoring source](../../docs/monitoring-sources.md), including both InfluxDB dialects, SDK plugins and workspace connections.

The three sources in this table use a nonempty `metrics` list. The query and command sources below use one `metric` per entry. Set `logging: true` on a source to retain CSV measurements in the artifacts directory. CSV logging defaults to off. Local entries combine into one client, with later fields taking precedence. Remote entries use separate clients.

| Entry key | Inputs and defaults | Data and failure behavior |
| --- | --- | --- |
| `local` | `label: local`, `interval: 1s`. Bundled metrics are `cpu`, `mem`, `disk-space` and `engine-loop`. Linux also enables `bytes-sent`, `bytes-recv`, `disk-read`, `disk-write` and `conn-all`. | CPU, memory and disk usage are percentages. Engine loop usage is a ratio. Linux adds byte rates and connection counts. Unsupported metrics or unavailable counters fail the run. |
| `graphite` | HTTP(S) `address` and target expressions. Defaults to a label from the address, `interval: 5s`, `timeout: 5s`, `until: 0s`. The default `from` lookback is 1,000 times the interval, or 5,000s. | Queries `/render` for the last non-null value per series. Responses are limited to 8 MiB. Failed polls clear cached readings, warn and retry at the next interval. |
| `server-agent` | PerfMon TCP `address` with optional port, default 4444. Label defaults to host and port. Interval defaults to 1s, truncated to whole seconds. Connection and handshake timeout defaults to 10s. | Requires a running compatible peer. Uses the peer's numeric scale. A bad frame or disconnect fails the run. |

### Query and command monitors

In a workload, put a **list** under each source key in the `monitoring` service. A list item defines one scalar signal. For a reusable example, see [Check queue lag](guide-monitoring.html#fail-a-run-when-queue-lag-exceeds-one-second).

| Common key | Contract |
| --- | --- |
| `label`, `metric` | Required strings. Start with an ASCII letter, digit or underscore. Dots and hyphens are also allowed after the first character. Up to 100 characters each. Use a unique pair per service. |
| `unit` | `count`, `seconds`, `milliseconds`, `percent`, `ratio`, `bytes/s` or `unspecified` (default). Describes the returned number. MiniPerf does not rescale the query result. |
| `interval`, `timeout` | Each defaults to 5s. Interval ranges from 1ms to 24h and timeout from 1ms to 120s. The first poll runs at startup. Each signal waits one interval after its poll finishes, independently of virtual users. Polls of the same signal never overlap. |
| `logging` | Defaults to `false`. Set `true` for `monitor-LABEL-METRIC.csv` with `ts,value,unit`. The timestamp is the local observation time in epoch seconds. Use a fresh artifacts directory. The file contains successful measurements only. |
| `reducer` | Query sources only. Choose `min`, `max`, `sum` or `mean` to combine multiple series in a poll. Without it, a multi-series answer is unavailable. Prometheus, Mimir and Loki also accept `each`, as do command and SSH sources: every series is checked on its own, up to 100. See [judge each series](guide-monitoring.html#judge-each-series). |

Use an HTTPS `endpoint` without credentials, query parameters or fragments. HTTP is accepted for `127.0.0.1`, `localhost` and `[::1]`. Redirects are refused. Fields ending in `Env` name process environment variables. Pass names only. Put secret values in the launching environment, outside YAML, query text and CLI overrides. [Grant each trusted kind](ref-cli.html#authorize-monitoring) that uses a credential binding, a command, SSH or a custom collector.

#### Prometheus, Mimir and Loki

All three require `endpoint` and a numeric `query` of at most 8,192 bytes. Optional `tokenEnv` supplies a bearer token. Use a base URL or the matching API route. The default operations are below.

| Source | Instant query | Expression |
| --- | --- | --- |
| `prometheus` | `/api/v1/query` | PromQL, for example `queue_lag_seconds{queue="orders"}` |
| `mimir` | `/prometheus/api/v1/query` | PromQL. Set `tenant` for a single `X-Scope-OrgID` header. |
| `loki` | `/loki/api/v1/query` | Numeric LogQL, for example `sum(count_over_time({app="books"}[1m]))`. Optional `tenant` as for Mimir. Raw log streams and histograms are unsupported. |

Instant results must be a scalar or vector. For `query_range`, set both `range` and `step`, for example `5m` and `15s`. Every series must have every point on the inclusive grid, at most 1,000 points. Range must divide evenly by step. Only the last value per series enters the reducer. `maxAge` defaults to 60s and checks freshness of the returned timestamp. All three durations take whole seconds from 1s to 24h. Limits are 1 MiB per response and 1,000 distinct series. Duplicate labels, warnings, gaps, nonnumeric or stale results invalidate the poll.

#### InfluxDB and Elasticsearch

Both require a base `endpoint`. The lookback `window` defaults to 1m and accepts 1ms through 24h. Responses are limited to 1 MiB and 1,000 series. The following settings select the protocol and authentication.

| Source | Required options | Optional settings |
| --- | --- | --- |
| `influxdb` v1 | `version: 1`, `dialect: influxql`, `database`, `query` | Supply both `usernameEnv` and `passwordEnv` for HTTP Basic authentication. Uses `/query` with millisecond timestamps. |
| `influxdb` v2 | `version: 2`, `dialect: flux`, `org`, `bucket`, `query` | `tokenEnv` for token authentication. Uses `/api/v2/query` with typed CSV. |
| `elasticsearch` | `index` naming an index, data stream or pattern | `apiKeyEnv` for the encoded API key, `timeField` (default `@timestamp`), `query`, `aggregation`, `field`, `percentile`, `groupBy`. `window` takes whole seconds. |

For InfluxDB, provide a structured `query` such as `{measurement: queue, field: lag_ms, tags: {queue: orders}}`. Tags are optional, with up to 32 exact string pairs. MiniPerf builds the query and reads the latest numeric value per series in the window. Raw InfluxQL, raw Flux and InfluxDB 3 SQL are unsupported.

Elasticsearch accepts one Query DSL filter object under `query`, for example `{term: {queue.keyword: orders}}`. The default `aggregation: count` takes no field and can return zero for an exact ungrouped count. Set `field` for `min`, `max`, `avg`, `sum` or `percentile`. Only the last requires `percentile` from 0 to 100. Use `groupBy` for terms buckets and `reducer` across buckets. Incomplete shards, skipped or unfinished clusters, truncated buckets and empty numeric aggregates produce no measurement. Check cluster and shard coverage even when the reported hit count is zero.

#### Datadog, Dynatrace and New Relic

Each requires `queryKeyEnv` and either a `query` (up to 8,192 characters) or a [`preset` with `service`](#apm-presets). Use a provider `site` or override the API base with `endpoint`. Never specify both. The `window` defaults to 5m and accepts 1s through 24h. `maxAge` defaults to the window and can be shortened to 1ms. MiniPerf takes the latest numeric point from **each** series before reducing. A missing or stale series invalidates the poll. The complete poll shares a 15s ceiling, 2 MiB response budget, 1,024 series and 50,000 points.

| Source | Settings | Protocol |
| --- | --- | --- |
| `datadog` | `apiKeyEnv` names the API key. `queryKeyEnv` names the application key. Sites are `datadoghq.com` (default), `datadoghq.eu`, `us3.datadoghq.com`, `us5.datadoghq.com`, `ap1.datadoghq.com` and `ddog-gov.com`. | Metrics v1 `/api/v1/query`. Include tags and grouping in the query, for example `max:queue.lag{queue:orders} by {host}`. |
| `dynatrace` | Provide the environment ID as `site` or set `endpoint`. For a classic token use a metric selector and optional `entitySelector`. | Classic Metrics v2, 1m resolution, up to 20 pages. A platform token starting with `dt0s16.` selects DQL on the apps host. Supply a time series query with filters in DQL. Omit `entitySelector`, `from:`, `to:` and `timeframe:`. MiniPerf polls pending queries every 300ms for up to 50 polls within the shared deadline. It ignores intermediate records and rejects truncation. Limit the final result to 100 records. |
| `newRelic` | `site` is `US` (default) or `EU`. Supply `accountId` as a positive integer or digit string up to 2147483647 and a New Relic user key via `queryKeyEnv`. | NerdGraph NRQL. Omit `SINCE` and `UNTIL`. MiniPerf adds the poll window and defaults to `TIMESERIES 1 minute`. Facets, numeric selections and percentile fields can produce multiple series. The CLI grant uses `new-relic`. |

#### Local and SSH commands

Both sources require POSIX and a trusted `command` array of 1–128 strings, up to 64 KiB including argument separators. The executable comes first. Use a read-only diagnostic. Keep secrets out of arguments. Direct shell executables are rejected. MiniPerf does not sandbox the executable. Use only commands and arguments you trust.

| Source | Configuration and behavior |
| --- | --- |
| `command` | Absolute executable path or a command name on `/usr/bin:/bin`. Runs locally without shell expansion, in `/` with `LC_ALL=C`, the fixed PATH and no inherited application variables. |
| `ssh` | Requires `host`, `user`, an absolute local `knownHosts` file and an absolute remote executable. `port` defaults to 22. Supply an absolute local `identity` file or use the agent socket in `SSH_AUTH_SOCK`. MiniPerf invokes `/usr/bin/ssh` in batch mode with strict host key checks and no forwarding. The remote host needs a POSIX login shell, `/bin/sh` and GNU `/usr/bin/timeout`. The client keeps the channel open so disconnection signals cancellation. The remote timeout also bounds a lost connection. Connections can be reused with a 15s idle limit. A `bastion` mapping (`host`, optional `port`, `user`, `knownHosts`, `identity`) routes through one jump host with the same strict checks. It defaults to the target's user and key files, needs TCP forwarding, and holds a shared connection with `/bin/cat` on the target until the monitor closes. No user SSH config or local fallback. |

Return one finite number on standard output or set `field` to read one top-level numeric JSON property. Dots are literal. A nonzero exit, timeout, invalid result or more than 64 KiB of combined stdout and stderr invalidates the poll. Standard error never supplies a measurement.

### Read all nine local counters

| Counter | Unit | Scope |
| --- | --- | --- |
| cpu | Percent | Non-idle CPU time across visible cores since the last reading |
| mem | Percent | Memory used relative to a smaller readable cgroup v2 limit, otherwise system memory |
| disk-space | Percent | Space unavailable on the filesystem holding the artifacts |
| engine-loop | Ratio | Node event loop utilization since the last measurement |
| bytes-recv, bytes-sent | Bytes per second | All visible Linux network interfaces, including loopback |
| disk-read, disk-write | Bytes per second | Linux block devices listed under /sys/block |
| conn-all | Count | TCP, UDP and Unix socket entries, including listeners |

Local values include unrelated machine activity. Use one local entry with the metrics you need. Multiple local entries merge their settings and later fields win. Keep a positive interval and allow time for engine checks between samples. Rate counters require readable Linux system files. Remove the last three rows of metrics on other platforms. CSV headers use sorted metric names and timestamps round to the nearest second.

### Graphite series

Add a Graphite source to a performance test to poll its HTTP render endpoint alongside the workload. Each entry has its own address, polling interval and metrics. Local counters and multiple Graphite sources can run together.

```yaml
services:
  - module: monitoring
    graphite:
      - address: http://127.0.0.1:8080
        label: application
        metrics:
          - app.checkout.queue
          - workers.*.load
        interval: 5s
        from: 1m
        until: 0s
        timeout: 5s
        logging: true
```

Set `address` to an HTTP or HTTPS base URL. A bare host and port use HTTP. A path prefix such as `http://127.0.0.1:8080/graphite` selects `/graphite/render`. Each metric expression is a separate `target` query parameter.

The polling interval and request timeout both default to five seconds. The client converts durations to whole seconds. A zero-second interval polls on every engine check. The timeout must be at least one second. The default `from` lookback follows the bundled client’s convention of 1,000 times the interval in seconds, or 5,000 seconds at the default interval. The default `until` is the current time.

Monitoring listeners receive the last non-null value in each returned series, the returned target name, the configured source label and the wall time of the poll. The default label derives from the address. The render response supplies no unit, so samples use `unspecified`. A series with no measured values produces no sample. Checks between polls can return the same cached sample with its original timestamp. A failed poll clears the cache, emits a warning and retries on the next interval. Render responses are limited to 8 MiB per poll.

CSV logging is off by default. With `logging: true`, `Graphite_logs_<label>.csv` contains one row per poll and one column per configured target. Missing values leave empty cells. If an expression returns different names, such as a wildcard matching several workers, `Graphite_series_<label>.csv` records those returned names and values in separate rows with columns `ts,target,value`. The latter file is created when an expanded series first returns a value.

### ServerAgent peers

The `monitoring` service can subscribe to metrics from a running PerfMon ServerAgent over TCP. Each `server-agent` entry opens its own connection. The default destination port is 4444. `label` names the sample source and defaults to `host:port`.

```yaml
services:
  - module: monitoring
    server-agent:
      - address: 127.0.0.1:4444
        label: worker-a
        interval: 1s
        metrics: [memory:total, cpu]
        logging: true
```

Preparation sends the protocol's `test` probe and requires the four-byte `Yep\n` reply. Startup sends the interval in whole seconds, truncating fractional seconds, then subscribes to the metrics in configuration order. The client delivers each complete row once and timestamps it when read. Values retain the peer's numeric scale. Metric options can change the unit, so the shared monitoring event reports the unit as `unspecified`.

With `logging: true`, the artifacts directory contains `SAlogs_<host>_<port>.csv` with epoch seconds and columns sorted by metric name. Additional connections to the same endpoint receive separate numbered files. A disconnected peer or invalid frame fails the run. The connect and handshake timeout defaults to 10 seconds and can be set with `timeout` on that entry. A quiet subscription simply waits for the next measurement. A service with criteria waits for one more reading after the workload, up to the interval plus 2 seconds and at most 60 seconds. Without one, each metric is a collection gap, so a required check is unavailable and the run exits 3. Shutdown sends `exit` and closes the client socket.

### Monitor templates

An object in `includedConfigs` creates a named instance of a local monitor file. Ordinary string entries still merge a configuration once. [Check two queues](guide-monitoring.html#check-two-queues-from-one-file) shows both files.

| Field | Contract |
| --- | --- |
| `path`, `as` | Required local filename and unique namespace. Up to 128 instances. Each instance prefixes source labels and matching criterion references with its namespace and a dot. |
| `sha256` | Optional lowercase, 64-character hexadecimal digest of the template file. Quote it. Every supplied pin must match, even on repeated imports. Run `sha256sum lag.yaml` to obtain it. |
| `monitorVersion` | Set to 1 in the template. Use one YAML document with one monitoring service. Nested includes and mixed ordinary and scoped imports of the same file are rejected. |
| `parameters` | Declare each name with `type` and an optional `default`. Use `number` for finite values, `duration` for explicit units and `identifier` for simple names up to 63 ASCII characters starting with a letter or underscore, followed by letters, digits, underscores or hyphens. |
| `profiles`, `profile`, `with` | A template can define named parameter sets in `profiles`. The caller selects one with `profile`. Explicit `with` values override the selected profile, which overrides defaults. Use `{env: NAME}` for a nonsecret process variable. |
| `services` | Give each signal a `label` and a `metric`. Use `{{name}}` for parameters in values. A whole numeric placeholder stays numeric. Keep executable paths, connection destinations and credential references fixed. |

The effective workload records resolved public parameters. Bind credentials with each adapter's environment fields. The upload planner checks referenced file bytes without resolving parameter values. A successful upload alone does not establish managed monitor execution.

### Offline monitor replay

Set `replay: true` next to `criteria` on a monitoring service. It defaults to false. MiniPerf records the checks and matching observations and gaps in their original order with the run end time in `monitor-replay.json`. Use a fresh artifact directory. Existing files are never overwritten. Configure at least one check. Logging CSV files is independent.

Run `miniperf monitor replay FILE` for JSON results. The command evaluates the saved criteria using recorded time, without plugins, polling or commands. An exit code of 3 means at least one failing check triggered. Warnings alone return 0. Malformed files return 1. This file is editable evidence, so verify its provenance before relying on its contents.

Limits are 16 MiB, 100,000 events, 128 services, 1,024 checks and 16,777,216 rolling window operations including insertions, expiry and reduction. Use a longer polling interval or shorter windows if recording exceeds the limits. Interrupted sessions may have no recording.

### Monitoring criteria

Put `criteria` beside the source lists under the same `monitoring` service. Match `source` to the item's `label` and specify its `metric`. Each list item takes exactly one trigger, either `above` (>), `below` (<), `atLeast` (≥) or `atMost` (≤). A number uses the signal's unit. A duration such as `1s` requires `unit: seconds` or `unit: milliseconds`. Use one suffix from `ms`, `s`, `m`, `h`, `d`.

| Rule option | Meaning |
| --- | --- |
| `for` | Optional positive duration. Trigger only after consecutive matching observations span this time. A nonmatch or gap resets the pending duration. |
| `grace` | Duration from the first valid sample, default 0s. Earlier readings do not enter the calculation. Required evidence and gap checks still apply. |
| `window` and `reducer` | Supply both for a rolling calculation. The positive duration excludes the left boundary and includes the evaluation instant. Choose `min`, `max`, `mean` or a nearest-rank percentile `p1` through `p100`. A partial window counts. More than 4,096 observations per check in the window makes evidence unavailable. |
| `when` | `always` checks each observation (default). `end` checks the last reading or the window ending at run completion. Recovery is possible before that point. Omit `for` and `policy: stop` with `end`. |
| `maxGap` | Optional positive duration. A longer gap between observations or between the last sample and the end makes evidence unavailable. Leave headroom for poll time as well as the interval. |
| `required` | Defaults to `true`. No samples, a failed collection, invalid or late samples or an excessive gap trigger the policy even without a threshold breach. `false` tolerates missing evidence while still checking observed values. |
| `policy` | `fail` (default) finishes the workload and fails the verdict. `stop` requests an early stop and fails. `warn` emits a warning without failing the check. A triggered criterion stays triggered after recovery. A failing criterion gives CLI exit code 3. |

The ten query and command sources report a gap on a failed poll and warn. Three in a row raise a collector alert. Ordinary polling resumes at the next interval unless the run stops. A valid zero counts as evidence. A source reducer combines series within one poll. A criterion reducer combines observations across polls. Duplicate JSON keys invalidate the poll. MiniPerf checks provider responses for errors, warnings and partial or truncated data before reducing series. A gap in a recording preserves the affected signal and omits the private provider response. The `for` duration spans local observations across polls.

## Collection limits

For the query adapters, plain HTTP is accepted only on loopback. Credentials are named by environment variable and need
`--allow-monitor KIND`. After a failed poll the collector waits until the next interval. Three
failures in a row print a collector alert. A query source that answers HTTP 429 (or 503 with `Retry-After`)
is left alone for that long, at most 24 hours, including the final poll after the work, so the check can end
without fresh evidence. `monitor-results.json` counts polls, failures, drops and `rateLimited` answers per
source.

Distributed runs poll from worker 0 only, once for the whole run. There is no leader replacement: if that
worker is lost, treat the run as failed. No other worker samples, so two owners never write the same signal
and clocks are never merged across workers. Ages are judged by worker 0's clock, and a plugin sample dated
more than 5 s ahead of it is refused. A `label.metric` pair can be defined once.

A monitoring block accepts up to 256 signals. Each has at most one poll in flight, a `timeout` of at most
2 minutes and no queue: a poll that is still running is counted as `dropped`. A replay recording stops at
16 MiB or 100,000 observations and then fails the run. In one local measurement, 20 one-second Prometheus
signals beside 5,000 requests added about 0.5 CPU seconds to 6.7 and dropped no polls.

A local command runs with no shell, from `/`, with only `PATH` and `LC_ALL` set. Exit status other than 0, output
over 64 KiB, output that is not the expected number and a run past `timeout` are all failed polls, and the
process group is killed. Standard error is discarded. MiniPerf cannot tell whether a command changes
anything, so allow only commands you know to be read-only. Planning and packing a project run no monitor.

## APM presets

Datadog, Dynatrace and New Relic support four presets with a service name. Choose `latency_p95`, `error_rate`, `cpu` or `memory` to use the provider query from the MaxoPerf console.

For a custom signal, replace both `preset` and `service` with `query`. Set `metric`, `unit` and the matching criterion for the new signal. These examples assume a queue lag metric in milliseconds.

| Provider | Custom query |
| --- | --- |
| Datadog | `max:queue.lag{queue:orders}` |
| Dynatrace with a classic token | `custom.queue.lag:max` |
| New Relic | `SELECT max(lag) FROM Queue` |

`reducer: each` keeps every series apart, named as the MaxoPerf chart names it (`host:web-1`, a New Relic
facet, or Dynatrace dimensions). Characters outside letters, digits and `_.:/@=;-` become `_`, and a criterion
applies to each series on its own. `min`, `max`, `sum` and `mean` return one number without a label.

The preset sets the unit. Latency is `seconds` (Datadog, New Relic) or `milliseconds` (Dynatrace, converted
from microseconds, so a number you compare with it is 1000 times smaller than in the console).
`error_rate` and `cpu` are `percent`. Datadog and Dynatrace `memory` are bytes, reported as `unspecified`.

## Breaches and timeline

Each entry of `checks` in `monitor-results.json` names its `source`, `metric` and `policy`. A failed check
adds `breach` with `observed`, `unit`, `comparison`, `threshold`, `ts`, `since` and `reason`
(`threshold` or `unavailable`). `timeline` lists the breaches in time order. To read it as text:

```sh
miniperf monitor replay out/monitor-replay.json --timeline
```

## Discovery, versions and isolation

```sh
miniperf monitor sources --plugin lag-reader
```

prints every source with its `version`, settings `schema` and `permission` (`explicit` needs
`--allow-monitor`; `credential` needs it once a `*-env` setting is used). Nothing is polled or run.
A plugin whose manifest `sdkVersion` does not include this SDK is refused. An error a plugin monitor throws
from its own timer, or a rejection it drops, fails a poll of that signal and leaves the load running.
A plugin that calls `process.exit` or blocks the event loop is not contained.

## Ownership, duplicates and clocks

One process owns collection: worker 0 of a distributed run. There is no replacement owner. If it is lost
the run fails, so one run never has two timelines or duplicate collectors. A repeated reading with the same
timestamp and value counts once; an earlier timestamp makes the check fail as late evidence. Timestamps are
compared with the clock of the polling worker, and a plugin sample more than 5 seconds ahead is rejected.

## Tested versions and limitations

| Source | Tested against | Limitations |
| --- | --- | --- |
| Prometheus | 3.17.0 | Instant or range queries with numeric samples. Native histograms are unsupported. |
| Grafana Mimir | 3.2.7 | one tenant per source |
| Grafana Loki | 3.7.11 | metric queries only; raw log lines are not stored |
| InfluxDB | 1.8 (InfluxQL), 2.7 (Flux) | InfluxDB 3 is not supported |
| Elasticsearch | 8.15.3 | Use whole seconds for `window`. OpenSearch is unverified. |
| Datadog, Dynatrace, New Relic | simulated responses only | not yet verified against a live vendor account |
| Command, SSH | POSIX, OpenSSH 10.2 | not available on Windows |

## Aggregation and pass criteria

| Aggregator | Behavior | Settings and limits |
| --- | --- | --- |
| `consolidator` | Groups performance observations by time, scenario, label, sample kind and outcome. | **Module** `percentiles` defaults to `[0, 50, 90, 95, 99, 99.9, 100]`. Values must be numbers from 0 to 100. Duplicate ranks collapse. Missing distributions cannot supply percentiles. |
| `functional-consolidator` | Selects functional case handling for compatible adapters and reports. The `-func` alias also disables the console. | Counts passed, failed, broken and skipped cases. A completed suite with failed cases may still exit successfully. Configure explicit criteria for a failing CI verdict. Unsupported performance-only adapters do not gain case reporting. |

For the performance consolidator, `ignore-labels` defaults to the prefix list `[ignore]`. Use a list even for one prefix. `generalize-labels` defaults to 500 and groups similar transaction labels per reader. Set it to 0 to turn off folding. Set `settings.rampUpExclude: true` to exclude the longest configured ramp-up. JTL buffering uses `min-buffer-len` of 2s, unbounded `max-buffer-len`, `buffer-multiplier` of 2 and `buffer-scale-choice` of 0.5, which selects the middle position among the sorted percentile ranks.

Put a `criteria` list on a `passfail` service or reporter for global rules. Execution and scenario lists scope rules to that execution. There are no rules by default.

| Criterion field | Values and defaults |
| --- | --- |
| `subject`, `condition`, `threshold` | Required for mappings. Subjects include `avg-rt`, `avg-lt`, `avg-ct`, `stdev-rt`, any percentile from `p0` to `p100`, `concurrency`, `hits`, `bytes`, `succ`, `fail` and response codes such as `rc500`. Use equality or ordered comparisons. Percentages apply to successes, failures and response codes. |
| `tier`, `label` | Defaults to all transaction labels. Select `request` or `step` for those populations. |
| `timeframe`, `logic` | Defaults to a final check. Timed windows use whole seconds with `for` by default, or `within` or `over`. |
| `optional` | `true` skips a rule whose label never appeared. Otherwise such a rule fails a local run with exit 3. |
| `stop`, `fail`, `message` | Both booleans default to true. Set `stop: false` to continue collecting results. A failed criterion produces exit code 3. Custom criterion classes are unsupported. |

## Reporters

| Reporter | Configuration and output | Defaults and limits |
| --- | --- | --- |
| `console` | Local live view. **Module** sets `disable`, `mode` and `filter`. Choose `mode: plain` for text. | Enabled unless quiet, explicitly disabled or excluded by placement. Filter defaults to `all`. Also accepts `passed`, `failed_error_code` and `failed_assertion`. Filtering changes the view without changing the saved verdict. |
| `proxy2jmx` | Record workload traffic through a MaxoPerf proxy recorder and write simple and smart JMX. See [recorder configuration](../../docs/services-proxy-recorder.md). | Local Linux or Windows. Needs an API key and a private datacenter with recorder support. |
| `final-stats` or `final_stats` | Final performance or case summary. Local performance summaries use transactions when available, otherwise requests, then steps. Only one tier contributes to the total. **Entry** switches `summary`, `percentiles`, `summary-labels`, `test-duration` and `failed-labels`. Set `dump-csv` or `dump-xml` to project-relative paths for performance exports. | First four switches default on, failed labels off. No export files by default. In functional mode `report-tests` defaults to `failed`. Use `all` and optionally `print-stacktrace: false` for concise case output. A MaxoPerf cloud run prints and exports the totals of its run, with percentiles 90 and 95 per label and 50 and 99 for the whole run. |
| `junit-xml` | **Entry** sets `filename` and `data-source`. Default `sample-labels` writes one case per transaction label. `pass-fail` writes one per criterion, including errors for unavailable criterion data. | Defaults to `xunit.xml` in artifacts with a numeric suffix on collision. A supplied path resolves from the project and may overwrite an existing file. The default uses individual functional cases when available. `dataSource: pass-fail` always selects criteria. Cases without a duration omit `time`. Unknown functional outcomes produce errors. For load tests, a confirmed failure with no category produces an error and an explicit assertion produces a failure. A label with unavailable verdicts and no known failures is marked skipped. No label report is written without samples. |
| `passfail` | Evaluates the reporter entry's `criteria`. | Uses the same evaluator as the service. Declare each rule once. |
| `influxdb-reporter` | Sends transaction metrics to InfluxDB 1.x. **Module** requires `database` and `measurement`. Set `host`, `port`, `https`, `username`, `password` and optional `application`. Entry `application` overrides the module. | Defaults to HTTP localhost port 8086. Enable HTTPS for remote systems. Entry `sendData` and `percentiles` default true. Disabling sending skips the ping and writes. Otherwise the reporter pings before execution, drains closed seconds periodically and flushes on completion. Requests time out after 30s. Connection and write failures fail the run. |
| `maxoperf` | Upload results to MaxoPerf, with live results when an API key is set. The `-report` alias selects it. | Opt-in external transfer. A cloud run records its own results. See [MaxoPerf runs](../../docs/maxoperf.md). |

## Provisioning

| Provider | Selection and configuration | Defaults and limits |
| --- | --- | --- |
| `local` | Run executors on this machine. `modules.local.capacity` caps concurrent execution entries. `sequential: true` or `-sequential` sets the cap to one. | Default provider. Omitted or zero capacity leaves the scheduler uncapped. Other capacities must be positive integers. This limits execution entries independently of each executor's virtual users. The bundled default executor is `jmeter`. |
| `cloud` | Run the workload on MaxoPerf. Set `MAXOPERF_API_KEY` or `modules.cloud.token`. | Settings, placement, uploads and limits are listed in [MaxoPerf runs](../../docs/maxoperf.md). |
| `maxoperf` | Interactive workload binding and launch through MaxoPerf. Requires a local entrypoint, project and workspace scope, credentials and explicit review. | Separate approvals for creation when needed, file changes and starting load. Noninteractive input cannot approve writes. Use the native journey cloud commands for frozen journey revisions. |

### MaxoPerf provider settings

Configure these keys under `modules.maxoperf`. They use the workload provider's existing spelling.

| Setting | Required values and behavior |
| --- | --- |
| Connection | `api-origin` or `MAXOPERF_API_URL`, plus `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID` in the environment. Optional `MAXOPERF_CONSOLE_URL` supplies the run link. |
| Existing test | Supply `project-id`, `workspace-id` and `test-id`. Review placement, load and the file comparison. Changed inputs invalidate the review. |
| New test | Supply `project-id`, `workspace-id`, `name`, `engine-kind`, a `load-profile` mapping and either a `location-plan` mapping or `private-datacenter-id`. Creation needs a separate confirmation. |
| Files | `assets` is an optional list of project-relative files. Automatic discovery follows supported includes, scenario scripts and data sources. Use distinct flat names. Dynamic or unverifiable references fail review. |

### Provisioning scope and final statistics

Set `runAt` or `run-at` on a built-in service or reporter entry to select the provisioning name written in the project. This includes custom names mapped to a built-in provisioning class. The runner checks the scope before starting shell commands, applying pass/fail criteria, or writing reports. An explicitly scoped console reporter also controls whether this run opens the terminal display.

```yaml
provisioning: local
services:
  - module: shellexec
    runAt: local
    prepare: echo preparing
reporting:
  - module: final-stats
    runAt: local
    summary-labels: true
    failed-labels: true
    test-duration: true
    dump-xml: stats.xml
```

Local performance runs show elapsed run time and a sorted summary of request labels by default. Each label includes its status, success percentage, mean response time in seconds and recorded error messages. `failed-labels: true` also prints a count for each label with failures. A historical sample with an unavailable verdict or timing retains that uncertainty in the summary. Set `summary-labels: false` or `test-duration: false` to suppress the corresponding log output. The XML export records the interval between the first and last observed transaction seconds independently of wall-clock duration.

With `settings.aggregator: functional-consolidator`, FinalStatus counts functional cases, including skips and setup errors. The default `report-tests: failed` prints failed and broken cases with the available native diagnostics. Use `report-tests: all` for one status line per case and `print-stacktrace: false` to suppress the reporter’s stacktrace blocks in that mode. The bundled local pytest executor records native exit 1 alongside reported failed or broken cases in functional mode. With no failing criterion, that completed run exits 0. A triggered failure criterion exits 3. Collection failures, missing results and abnormal process exits still fail the run. Native case events carry up to 16,384 characters of redacted stacktrace when their result source supplies one.

A `cloud` run prints the totals, verdict and console link of its MaxoPerf run. Set `modules.maxoperf.generate-failed-transactions` to write `failed_transactions.json` for a local run. See [MaxoPerf runs](../../docs/maxoperf.md) for cloud runs, location listing and preflight.

## Placement, aliases and extensions

See [Extending MiniPerf](../guides/extending.md) to choose between a project tool, a lifecycle hook and an SDK plugin.

Use `runAt` on a service or reporter entry to select the authored provisioning name. A mismatch skips the entry. This filters modules on the client and does not install a service on remote workers. For `appium` and `virtual-display`, omit `runAt` on active entries because their strict option checks reject it. Use a separate local configuration layer for those services.

Repeated entries merge once per configured alias for services `install-checker`, `monitoring`, `virtual-display`, `jmx-rampup` and `proxy2jmx`, and reporters `console`, `influxdb-reporter` and `maxoperf`. The first position is retained. Lists append, mappings merge and later scalar values win before placement filtering. Other entries keep independent instances.

Use the spellings shown in the tables. Options with a registered alternative such as `runAt` and `run-at` accept either form. Supplying both in one mapping fails. Keep literal module names, plugin keys and metric names unchanged.

The native journey engine takes its own [engine plugin parts](../guides/engine-plugins.md): `schedulers`, `transports`, `requestHooks`, `steps`, `extractors`, `checks`, `dataSources` and `listeners` as `outputs`. A journey lists them under `plugins`, not `settings.plugins`.

Installed extensions require `settings.plugins` and namespaced contribution IDs. Select additional sample consumers through `settings.sampleListeners`. Each listener must implement `onSample`. Duplicate listeners and recursive sample emission are rejected. Only load packages you trust.

## Compatibility-only and unsupported behavior

| Name or feature | What happens |
| --- | --- |
| `screenshoter`, `capturehar` | Local compatibility stubs warn and produce no screenshots or HAR. Nonlocal selection fails. |
| `maxoperf_aggregate_ldjson` | Accepted reporter marker. The runner owns KPI and error LDJSON output. The marker creates no additional writer and configures no upload. |
| Legacy `class` strings | A class in a `<vendor>.modules.` package with a recognized simple name maps to that built-in. Unknown classes fail resolution. Arbitrary Python modules cannot be loaded by supplying a class name. |
| Unknown modules and monitoring sources | Unregistered contributions and unsupported monitoring source names fail. A matching name in a configuration file alone does not provide an implementation. |
