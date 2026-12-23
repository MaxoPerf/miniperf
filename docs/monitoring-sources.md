# Monitoring sources and YAML examples

Use a monitor to check the load generator or the system under test while requests run. A checkout can return HTTP 200 while the orders queue falls behind. A queue monitor can fail that run even if every request passed. Monitor queries do not count as workload requests or add to measured request latency.

| What to check | Choose an example |
| --- | --- |
| Runner and server capacity | [Local counters](#local-counters), [ServerAgent](#serveragent), [Graphite](#graphite) |
| Queue lag | [Prometheus](#prometheus), [Grafana Mimir](#grafana-mimir), [InfluxDB 1](#influxdb-1), [InfluxDB 2](#influxdb-2) |
| Log events | [Grafana Loki](#grafana-loki), [Elasticsearch](#elasticsearch) |
| Checkout latency | [Datadog](#datadog), [Dynatrace](#dynatrace), [New Relic](#new-relic) |
| Custom measurements | [Local command](#local-command), [SSH](#ssh), [SDK plugin](#sdk-plugin) |
| Other ways to run | [Journey YAML](#journey-yaml), [MaxoPerf workspace connection](#use-a-maxoperf-apm-connection) |

## Set up a source

For a **workload**, copy one example into your YAML. If you already have a `services` list, add the monitoring entry to it. To combine sources, keep one `criteria` list, use distinct labels and match each check's `source` to its row's `label`. For a **journey**, use [`monitors`](#journey-yaml).

Choose a **policy** for each check. The default `fail` finishes the workload and returns exit 3 on a breach. Use `warn` to continue with an advisory or `stop` to end the run early and fail it. Omit `criteria` to collect readings without setting a threshold. A required check can fail when evidence is missing. See [criteria and time windows](https://miniperf.io/library/ref-modules.html#monitoring-criteria).

### Local command

Try this on Linux with MiniPerf and `/usr/bin/printf`. Save the following as `run.yaml` in a fresh directory. It replays one recorded checkout and takes fresh readings from a command that prints a fixed delay in milliseconds. It sends no traffic to a checkout service.

<!-- file: run.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: input.jtl
services:
  - module: monitoring
    command:
      - label: orders
        metric: lag
        unit: milliseconds
        command: [/usr/bin/printf, "%s", "1001"]
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
    replay: true
```

Review the executable first. `--allow-monitor command` authorizes every command monitor in this run.

```sh
printf '%s\n' 'timeStamp,elapsed,label,responseCode,responseMessage,success' \
  '1000,25,checkout,200,OK,true' > input.jtl
miniperf -n --allow-monitor command -o settings.artifactsDir=out run.yaml
echo "$?"
miniperf monitor replay out/monitor-replay.json --timeline
```

Expect one successful checkout and exit **3**. The command returned 1,001 ms. Change `"1001"` to `"1000"` and run again with `settings.artifactsDir=boundary`. Exactly one second passes because `above` is strict. Check `monitor-orders-lag.csv` for the readings and `miniperf-verdict.json` for the verdict. [Watch a separate `queue.lag` command demo](recordings/monitors/command.cast).

### Try a different source

Keep the `execution` block and `input.jtl` from the local example. Replace the entire `services` block with one of the following examples. Each makes **live** measurements even when you replay saved requests. Use a longer workload to observe changes over time.

- Replace sample hosts, tenants, service names, IDs and paths with your own. Only query systems you have permission to monitor.
- Export credentials in the launching environment. A field ending in `Env` holds the variable name. Never put its value in YAML.
- Use `miniperf -n -o settings.artifactsDir=out-local run.yaml` for the local counters. Choose a fresh directory each time. For a source with a grant, add the indicated flag before `run.yaml`. For example, use `miniperf -n -o settings.artifactsDir=out-mimir --allow-monitor mimir run.yaml`.
- Set `logging: true` to retain CSV readings. Query and command sources default to a 5s interval and a 5s timeout. A missing, stale or partial response is a gap. [Diagnose a missing reading](#troubleshoot-a-source) before trusting the result.

## Machine and server metrics

[Run the three-source example](../examples/integrations/monitoring/three-sources.yaml) to compare the generator, a Graphite endpoint and a ServerAgent peer in one recorded experiment. These three sources take a list named `metrics`. Query and command sources use one `metric` per row.

### Local counters

Warn if the load generator exceeds 90% CPU. Read `local_monitoring_logs.csv` to compare CPU, memory, disk usage and event loop utilization. [See all nine counters and their units](https://miniperf.io/library/guide-monitoring.html#read-all-nine-local-counters).

```yaml
services:
  - module: monitoring
    local:
      - label: runner
        metrics: [cpu, mem, disk-space, engine-loop]
        interval: 1s
        logging: true
    criteria:
      - {source: runner, metric: cpu, above: 90, policy: warn}
```

### ServerAgent

Subscribe to a [PerfMon ServerAgent peer](monitoring-server-agent.md) on a trusted network. Confirm the peer reports CPU on a 0–100 scale before using this warning threshold.

```yaml
services:
  - module: monitoring
    serverAgent:
      - address: 127.0.0.1:4444
        label: worker
        metrics: [cpu, "memory:total"]
        interval: 1s
        logging: true
    criteria:
      - {source: worker, metric: cpu, above: 90, policy: warn}
```

### Graphite

Fail above 500 pending orders. [Graphite](monitoring-graphite.md) returns the last non-null value for each series in the lookback window. Match the criterion to the returned series name.

```yaml
services:
  - module: monitoring
    graphite:
      - address: http://127.0.0.1:8080
        label: jobs
        metrics: [orders.queue.depth]
        from: 1m
        logging: true
    criteria:
      - {source: jobs, metric: orders.queue.depth, above: 500}
```

## Queue metrics

The next four checks all fail above one second. Set `unit` to the unit the query actually returns. When several instances match, `reducer: max` checks the slowest one.

### Prometheus

Read a gauge in seconds from a local Prometheus server. For an authenticated endpoint, use HTTPS, add `tokenEnv: PROM_TOKEN` and grant `--allow-monitor prometheus`. [Separate Prometheus `queue.lag` demo](recordings/monitors/prometheus.cast).

```yaml
services:
  - module: monitoring
    prometheus:
      - label: orders
        metric: lag
        unit: seconds
        endpoint: http://127.0.0.1:9090
        query: 'queue_lag_seconds{queue="orders"}'
        reducer: max
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

### Grafana Mimir

Use the same PromQL query with one tenant per row. Export `MIMIR_TOKEN` and grant `--allow-monitor mimir`. [Separate Grafana Mimir `queue.lag` demo](recordings/monitors/mimir.cast).

```yaml
services:
  - module: monitoring
    mimir:
      - label: orders
        metric: lag
        unit: seconds
        endpoint: https://mimir.example.com
        query: 'queue_lag_seconds{queue="orders"}'
        reducer: max
        tenant: team-a
        tokenEnv: MIMIR_TOKEN
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

### InfluxDB 1

Use InfluxQL with a database on a local server. MiniPerf builds the query from the measurement, field and tags. It takes the latest point in each series. [Separate InfluxDB `queue.lag` demo](recordings/monitors/influxdb.cast).

```yaml
services:
  - module: monitoring
    influxdb:
      - label: orders
        metric: lag
        unit: milliseconds
        endpoint: http://127.0.0.1:8086
        query:
          measurement: queues
          field: lag_ms
          tags:
            queue: orders
        reducer: max
        version: 1
        dialect: influxql
        database: shop
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

### InfluxDB 2

Use Flux with an organization and bucket. Export `INFLUX_TOKEN` and grant `--allow-monitor influxdb`. Both versions here read milliseconds. [Separate InfluxDB `queue.lag` demo](recordings/monitors/influxdb.cast).

```yaml
services:
  - module: monitoring
    influxdb:
      - label: orders
        metric: lag
        unit: milliseconds
        endpoint: http://127.0.0.1:8086
        query:
          measurement: queues
          field: lag_ms
          tags:
            queue: orders
        reducer: max
        version: 2
        dialect: flux
        org: shop
        bucket: operations
        tokenEnv: INFLUX_TOKEN
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

## Metrics from logs

### Grafana Loki

Extract numeric `lag_ms` values from logfmt records. This LogQL metric query checks the maximum over the last minute. Export `LOKI_TOKEN` and grant `--allow-monitor loki`. [Separate Grafana Loki `queue.lag` demo](recordings/monitors/loki.cast).

```yaml
services:
  - module: monitoring
    loki:
      - label: orders
        metric: lag
        unit: milliseconds
        endpoint: https://loki.example.com
        tenant: team-a
        tokenEnv: LOKI_TOKEN
        query: >-
          max_over_time({app="orders"} | logfmt
          | unwrap lag_ms | __error__="" [1m])
        reducer: max
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

### Elasticsearch

Fail if more than ten checkout documents have level `ERROR` in the last minute. The default time field is `@timestamp`. Export `ES_KEY` and grant `--allow-monitor elasticsearch`. [Separate Elasticsearch `queue.lag` demo](recordings/monitors/elasticsearch.cast).

```yaml
services:
  - module: monitoring
    elasticsearch:
      - label: checkout
        metric: errors
        unit: count
        endpoint: https://es.example.com
        index: checkout-*
        window: 1m
        query:
          term:
            level.keyword: ERROR
        aggregation: count
        apiKeyEnv: ES_KEY
        logging: true
    criteria:
      - {source: checkout, metric: errors, above: 10}
```

## Application performance monitoring

Check the 95th percentile of checkout latency against 800 ms. The [preset](#apm-presets) supplies the query and its unit. The recordings use simulated vendor responses. Verify your service name and query results in your account before relying on the threshold.

### Datadog

Choose the site for your account. Export the API key as `DD_API_KEY` and the application key as `DD_APP_KEY`. Grant `--allow-monitor datadog`. [Separate Datadog `queue.lag` demo](recordings/monitors/datadog.cast).

```yaml
services:
  - module: monitoring
    datadog:
      - label: checkout
        metric: p95
        service: checkout
        preset: latency_p95
        site: datadoghq.com
        apiKeyEnv: DD_API_KEY
        queryKeyEnv: DD_APP_KEY
        reducer: max
        interval: 30s
        logging: true
    criteria:
      - {source: checkout, metric: p95, above: 800ms}
```

### Dynatrace

Replace `abc12345` with the environment ID. Export `DT_TOKEN` and grant `--allow-monitor dynatrace`. [Separate Dynatrace `queue.lag` demo](recordings/monitors/dynatrace.cast).

```yaml
services:
  - module: monitoring
    dynatrace:
      - label: checkout
        metric: p95
        service: checkout
        preset: latency_p95
        site: abc12345
        queryKeyEnv: DT_TOKEN
        reducer: max
        interval: 30s
        logging: true
    criteria:
      - {source: checkout, metric: p95, above: 800ms}
```

### New Relic

Use your account ID and region (`US` or `EU`). Export `NR_KEY` and grant `--allow-monitor new-relic`. The YAML key also accepts `new-relic`. [Separate New Relic `queue.lag` demo](recordings/monitors/new-relic.cast).

```yaml
services:
  - module: monitoring
    newRelic:
      - label: checkout
        metric: p95
        service: checkout
        preset: latency_p95
        site: US
        accountId: 1234567
        queryKeyEnv: NR_KEY
        reducer: max
        interval: 30s
        logging: true
    criteria:
      - {source: checkout, metric: p95, above: 800ms}
```

## Custom measurements

### SSH

The [SSH prerequisites](https://miniperf.io/library/ref-modules.html#local-and-ssh-commands) include `/bin/sh` and GNU `/usr/bin/timeout` on the remote host. Run a read-only executable there that prints lag in milliseconds. Point both key paths at local files. Verify the host fingerprint before granting `--allow-monitor ssh`. [Separate SSH `queue.lag` demo](recordings/monitors/ssh.cast).

```yaml
services:
  - module: monitoring
    ssh:
      - label: orders
        metric: lag
        unit: milliseconds
        host: worker.example.com
        user: reader
        knownHosts: /home/reader/.ssh/known_hosts
        identity: /home/reader/.ssh/id_ed25519
        command: [/usr/local/bin/queue-lag-ms, orders]
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

### SDK plugin

First [build and install the sample reader](https://miniperf.io/library/guide-monitor-extension.html) and create `orders.txt` as shown there. Add the plugin to your workload settings and grant `--allow-monitor lag-reader:file`. The unsigned local sample also requires `--allow-unsigned-plugin`. Review the code before loading it.

```yaml
settings:
  plugins:
    - lag-reader
services:
  - module: monitoring
    lag-reader:file:
      - label: orders
        metric: lag
        unit: milliseconds
        queue: orders
        logging: true
    criteria:
      - {source: orders, metric: lag, above: 1s}
```

## Journey YAML

Add this top-level block to an existing journey and run `miniperf run shop.yaml --frozen --output results` with your journey filename. Allow enough time for readings above one second to span 15 seconds. A reading at or below one second resets that timer. A collection gap longer than 12 seconds can also fail the required check. See [reusable monitors](https://miniperf.io/library/guide-monitoring.html#check-a-queue-from-a-journey) for shared project files.

```yaml
monitors:
  prometheus:
    - label: orders
      metric: lag
      unit: seconds
      endpoint: http://127.0.0.1:9090
      query: queue_lag_seconds{queue="orders"}
      reducer: max
      interval: 5s
  criteria:
    - source: orders
      metric: lag
      above: 1s
      for: 15s
      maxGap: 12s
      policy: stop
```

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

## Troubleshoot a source

A failed poll prints `Monitor LABEL.METRIC timed out` or `Monitor LABEL.METRIC returned no valid measurement`,
with `(stale)`, `(clock-skew)`, `(partial)`, `(missing)` or `(malformed)` when MiniPerf can tell which.
Provider messages are never printed, because they can carry private data. In `monitor-results.json`,
`collectors` shows `polls`, `failed` and `dropped` for each signal.

A plugin-supplied observation timestamp is judged against the polling worker's own clock: up to 5 s ahead
is tolerated as ordinary skew, older than two poll intervals plus the timeout is stale. A timestamp more
than 5 s in the future is neither accepted nor folded into `(stale)`; it is its own `(clock-skew)` gap, and
`collectors` carries a running `clockSkew` count for the signal so a drifting source clock is visible in the
evidence without widening the tolerance.

| Seen | Meaning | What to do |
| --- | --- | --- |
| `Authorize this monitor explicitly with --allow-monitor KIND` | The grant is missing. | Add the flag, after reading what the row runs or which variable it reads. |
| `timed out` | No answer within `timeout` (default 5s). | Check the route to the host, then raise `timeout`. |
| `returned no valid measurement` with no reason | Refused connection, rejected credential, HTTP error, several series without `reducer`, or a failing command. | Run the same query or command by hand with the same account. |
| `(stale)` | The newest point is older than the row accepts. | Check that the producer still writes and that both clocks agree. |
| `(clock-skew)` | The point's timestamp is more than 5 s ahead of the polling worker's clock. | Check NTP on the box that produced the timestamp. |
| `(missing)` | The query matched nothing. | Check the metric name, labels and tenant. |
| `rateLimited` above 0 | The provider asked MiniPerf to slow down. | Raise `interval` or the provider quota. |
| `clockSkew` above 0 | A source's clock is running ahead of the polling worker's. | Fix NTP on the source; do not widen the tolerance. |
| `dropped` above 0 | The previous poll was still running. | Raise `interval`, or make the query or command faster. |

### Provider checks

- **Prometheus, Mimir, Loki**: test the same instant query at `/api/v1/query`, `/prometheus/api/v1/query` or `/loki/api/v1/query` respectively. For Mimir and Loki with authentication on, `tenant` must name the tenant that holds the data.
- **InfluxDB**: `dialect` must match `version` (1 with `influxql`, 2 with `flux`), and `org` and `bucket` or
  `database` must be the ones the data is written to.
- **Elasticsearch**: the API key needs read access to the index. `window` must be whole seconds. A partial or
  truncated answer is a gap, so narrow the query or the `group-by`.
- **Datadog**: `site` must be the site of the account. Both the API key and the application key are read.
- **Dynatrace**: `site` is the environment id. A `dt0s16.` platform token runs DQL and takes no entity
  selector. Any other token runs a metric selector.
- **New Relic**: `site` is `US` or `EU` and `accountId` is the account that owns the data. Remove `SINCE` and
  `UNTIL` from the query.
- **Command**: give an absolute path and one argument per item. The program must print one finite number, or
  the mapped JSON object, on standard output and exit 0.
- **SSH**: add the host key to the `knownHosts` file yourself and check its fingerprint first. A changed key is
  refused. `identity` and `knownHosts` must be absolute paths.

## Use a MaxoPerf APM connection

With `provisioning: maxoperf`, a `workspace` row points at an APM connection of the MaxoPerf workspace. The workload holds no credential. MaxoPerf judges the threshold at the end of the run, so each row needs a `when: end` criterion. Replace the example connection ID and key. The numeric limit uses the saved query’s unit. Here the query returns milliseconds.

```yaml
provisioning: maxoperf
services:
  - module: monitoring
    workspace:
      - {label: api, metric: p95, integration: wapm-0123456789, query: {key: latency}}
    criteria:
      - {source: api, metric: p95, above: 800, when: end}
```

A query with only a `key` selects the query saved under that key on the test's attachment in the console. MiniPerf does not remove it when you remove the row. To define the query in the workload, add `preset` and `service`, or `query`.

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

## Terminal recordings

Each recording runs one failing `queue.lag` check and shows the sample that broke it. Play one with
`asciinema play docs/recordings/monitors/loki.cast`. The Datadog, Dynatrace and New Relic recordings run
against local stand-ins that answer like the vendor API, not against the vendor service.

| Real server | Local stand-in |
| --- | --- |
| [command](recordings/monitors/command.cast), [SSH](recordings/monitors/ssh.cast), [Prometheus](recordings/monitors/prometheus.cast), [Mimir](recordings/monitors/mimir.cast), [Loki](recordings/monitors/loki.cast), [Elasticsearch](recordings/monitors/elasticsearch.cast), [InfluxDB](recordings/monitors/influxdb.cast) | [Datadog](recordings/monitors/datadog.cast), [Dynatrace](recordings/monitors/dynatrace.cast), [New Relic](recordings/monitors/new-relic.cast) |
