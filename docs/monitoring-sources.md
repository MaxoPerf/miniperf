# Monitoring sources: setup, supported versions and limitations

One criterion judges every source. Change the source rows and keep the check:

```yaml
criteria:
  - {source: queue, metric: lag, above: 1s}   # 1000 ms passes, 1001 ms fails
```

Each row below goes under `- module: monitoring` next to `criteria`. Every row also takes `label`, `metric`,
`unit`, `interval` (default 5s), `timeout` (default 5s) and `logging`. A failed, empty, stale or partial poll
is a gap, never zero, and a required check without evidence fails the run with exit 3.

| Source | Row | Qualified against | Limitations |
| --- | --- | --- | --- |
| `prometheus` | `{endpoint: 'http://127.0.0.1:9090', query: 'lag_ms{queue="orders"}'}` | Prometheus 3.17.0 server | Instant or `range` plus `step` queries. Numeric series only, no native histograms. Several series need `reducer`. Credential is a bearer token (`tokenEnv`). |
| `mimir` | `{endpoint: 'https://mimir.example', tenant: team-a, query: 'lag_ms'}` | Mimir 3.2.7, single binary, multitenancy on | One tenant per row. Another tenant is a gap. |
| `loki` | `{endpoint: 'https://loki.example', tenant: team-a, query: 'max_over_time({app="q"} \| logfmt \| unwrap lag_ms [1m])'}` | Loki 3.7.11 with auth on | LogQL metric queries only. Raw log lines are not stored. |
| `influxdb` 1 | `{endpoint: 'http://127.0.0.1:8086', version: 1, dialect: influxql, database: queues, query: {measurement: lag, field: lag_ms}}` | InfluxDB 1.8.10 | InfluxQL only. Latest point per series. No free-form query text. |
| `influxdb` 2 | `{endpoint: 'http://127.0.0.1:8086', version: 2, dialect: flux, org: team, bucket: queues, tokenEnv: INFLUX_TOKEN, query: {measurement: lag, field: lag_ms}}` | InfluxDB 2.7.12 | Flux only. InfluxDB 3 SQL is not supported. |
| `elasticsearch` | `{endpoint: 'https://es.example', index: queues, field: lag_ms, aggregation: max, apiKeyEnv: ES_KEY}` | Elasticsearch 8.15.3 | `window` in whole seconds. `count`, `min`, `max`, `avg`, `sum`, `percentile`; optional `group-by` terms buckets (up to 1000, no truncation). OpenSearch is not qualified. |
| `datadog` | `{site: datadoghq.eu, query: 'max:queue.lag{queue:orders}', apiKeyEnv: DD_API_KEY, queryKeyEnv: DD_APP_KEY}` | Simulated responses only | No vendor account run yet. |
| `dynatrace` | `{site: abc12345, query: 'custom.queue.lag:max', queryKeyEnv: DT_TOKEN}` | Simulated responses only | No vendor account run yet. A `dt0s16.` platform token switches the query to DQL. |
| `new-relic` | `{site: EU, accountId: 1234567, query: 'SELECT max(lag) FROM Queue', queryKeyEnv: NR_KEY}` | Simulated responses only | No vendor account run yet. No `SINCE`/`UNTIL`; MiniPerf supplies the window. |
| `command` | `{command: [/usr/local/bin/queue-lag, orders]}` | Linux | Argument array, no shell, 64 KiB output. Needs `--allow-monitor command`. |
| `ssh` | `{host: db1, user: reader, identity: /home/me/key, knownHosts: /home/me/known_hosts, command: [/usr/local/bin/queue-lag]}` | OpenSSH 10.2 server and client, loopback | Strict host key check, nothing learned on first use. Needs `--allow-monitor ssh`. A remote process that ignores the disconnect can outlive the session; bound it on the host, for example with `/usr/bin/timeout`. |

Plain HTTP is accepted only on loopback. Credentials are named by environment variable and need
`--allow-monitor KIND`. A collector never retries inside a poll: the next interval polls again, and three
failures in a row print a collector alert. A query source that answers HTTP 429 (or 503 with `Retry-After`)
is left alone for that long, at most 24 hours, including the final poll after the work, so the check can end
without fresh evidence. `monitor-results.json` counts polls, failures, drops and `rateLimited` answers per
source.

Monitor queries run beside the workload. Their duration is never added to request latency or request counts.

Distributed runs poll from worker 0 only, once for the whole run. There is no leader replacement: if that
worker is lost, treat the run as failed. No other worker samples, so two owners never write the same signal
and clocks are never merged across workers. Ages are judged by worker 0's clock, and a plugin sample dated
more than 5 s ahead of it is refused. A `label.metric` pair can be defined once.

A monitoring block accepts up to 256 signals. Each has at most one poll in flight, a `timeout` of at most
2 minutes and no queue: a poll that is still running is counted as `dropped`. A replay recording stops at
16 MiB or 100,000 observations and then fails the run. In one local measurement, 20 one-second Prometheus
signals beside 5,000 requests added about 0.5 CPU seconds to 6.7 and dropped no polls.

A command runs with no shell, from `/`, with only `PATH` and `LC_ALL` set. Exit status other than 0, output
over 64 KiB, output that is not the expected number and a run past `timeout` are all failed polls, and the
process group is killed. Standard error is discarded. MiniPerf cannot tell whether a command changes
anything, so allow only commands you know to be read-only. Planning and packing a project run no monitor.

See the monitoring guide on the MiniPerf site for criteria, templates and replay.

## Set up a source

1. Put the row and its criterion under `- module: monitoring`.
2. Export every variable that a `...Env` setting names. The workload holds only the name.
3. Allow the kinds that need it: `command`, `ssh`, plugin sources, and any row with a `...Env` setting, for
   example `miniperf run load.yaml --allow-monitor datadog`.
4. Use a new results directory and read `monitor-results.json` in it after the run.

## Troubleshoot a source

A failed poll prints `Monitor LABEL.METRIC timed out` or `Monitor LABEL.METRIC returned no valid measurement`,
with `(stale)`, `(partial)`, `(missing)` or `(malformed)` when MiniPerf can tell which. Provider messages are
never printed, because they can carry private data. In `monitor-results.json`, `collectors` shows `polls`,
`failed` and `dropped` for each signal.

| Seen | Meaning | What to do |
| --- | --- | --- |
| `Authorize this monitor explicitly with --allow-monitor KIND` | The grant is missing. | Add the flag, after reading what the row runs or which variable it reads. |
| `timed out` | No answer within `timeout` (default 5s). | Check the route to the host, then raise `timeout`. |
| `returned no valid measurement` with no reason | Refused connection, rejected credential, HTTP error, several series without `reducer`, or a failing command. | Run the same query or command by hand with the same account. |
| `(stale)` | The newest point is older than the row accepts. | Check that the producer still writes and that both clocks agree. |
| `(missing)` | The query matched nothing. | Check the metric name, labels and tenant. |
| `rateLimited` above 0 | The provider asked MiniPerf to slow down. | Raise `interval` or the provider quota. |
| `dropped` above 0 | The previous poll was still running. | Raise `interval`, or make the query or command faster. |

Per source:

- **Prometheus, Mimir, Loki**: open `ENDPOINT/api/v1/query` (Loki: `/loki/api/v1/query_range`) with the same
  query first. For Mimir and Loki with authentication on, `tenant` must name the tenant that holds the data.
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

On a `-cloud` run, a `workspace` row points at an APM connection of the MaxoPerf workspace. The workload holds no credential. MaxoPerf judges the threshold at the end of the run, so each row needs a `when: end` criterion.

```yaml
services:
  - module: monitoring
    workspace:
      - {label: api, metric: p95, integration: wapm-0123456789, query: {key: latency}}
    criteria:
      - {source: api, metric: p95, above: 800, when: end}
```

A query with only a `key` selects the query saved under that key on the test's attachment in the console. MiniPerf does not remove it when you remove the row. To define the query in the workload, add `preset` and `service`, or `query`.

## APM presets

Datadog, Dynatrace and New Relic rows accept `preset` with `service` in place of `query`:
`latency_p95`, `error_rate`, `cpu` or `memory`, with the same provider query as the MaxoPerf console.

```yaml
datadog:
  - label: checkout
    metric: latency
    preset: latency_p95   # seconds from Datadog and New Relic, milliseconds from Dynatrace
    service: checkout
    api-key-env: DD_API_KEY
    query-key-env: DD_APP_KEY
```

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
| Prometheus | 3.17.0 | |
| Grafana Mimir | 3.2.7 | one tenant per source |
| Grafana Loki | 3.7.11 | metric queries only; raw log lines are not stored |
| InfluxDB | 1.8 (InfluxQL), 2.7 (Flux) | InfluxDB 3 is not supported |
| Elasticsearch | 8.15.3 | `window` must be whole seconds |
| Datadog, Dynatrace, New Relic | simulated responses only | not yet verified against a live vendor account |
| Command, SSH | POSIX, OpenSSH 10.2 | not available on Windows |

## Terminal recordings

Each recording runs one failing `queue.lag` check and shows the sample that broke it. Play one with
`asciinema play docs/recordings/monitors/loki.cast`. The Datadog, Dynatrace and New Relic recordings run
against local stand-ins that answer like the vendor API, not against the vendor service.

| Real server | Local stand-in |
| --- | --- |
| [command](recordings/monitors/command.cast), [SSH](recordings/monitors/ssh.cast), [Prometheus](recordings/monitors/prometheus.cast), [Mimir](recordings/monitors/mimir.cast), [Loki](recordings/monitors/loki.cast), [Elasticsearch](recordings/monitors/elasticsearch.cast), [InfluxDB](recordings/monitors/influxdb.cast) | [Datadog](recordings/monitors/datadog.cast), [Dynatrace](recordings/monitors/dynatrace.cast), [New Relic](recordings/monitors/new-relic.cast) |
