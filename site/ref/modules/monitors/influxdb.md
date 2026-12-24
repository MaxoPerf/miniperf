# influxdb monitor: read the latest point

Reads the latest point of an InfluxDB measurement while the load runs, with InfluxQL on version 1 or Flux on version 2. Use it to fail a run on a metric stored in InfluxDB.

The example needs InfluxDB 1 on port 8086 with a current `queues` point in the `shop` database, and `node examples/engines/load-lab/server.mjs` (the target on port 8787).

<!-- file: shop.yaml -->
```yaml
version: 1
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8787/
execution:
  - {scenario: shop, executor: http}
monitors:
  influxdb:
    - label: orders
      metric: lag
      unit: milliseconds
      endpoint: http://127.0.0.1:8086
      version: 1
      dialect: influxql
      database: shop
      query:
        measurement: queues
        field: lag_ms
        tags: {queue: orders}
  criteria:
    - {source: orders, metric: lag, above: 1s}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. For version 2, replace `database` with `org` and `bucket`, and set `version: 2` and `dialect: flux`.

In a Workload file, put the same `influxdb` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `endpoint` | URL, required | HTTPS, or HTTP on loopback, without credentials, query or fragment. |
| `version` | `1` or `2`, required | Server version. |
| `dialect` | required | `influxql` with version 1, `flux` with version 2. |
| `database` | string, required for 1 | Database. |
| `usernameEnv`, `passwordEnv` | variable names, unset | Basic authentication for version 1. Set both or neither. |
| `org`, `bucket` | strings, required for 2 | Organization and bucket. |
| `tokenEnv` | variable name, unset | Token for version 2. |
| `query` | mapping, required | `measurement`, `field` and optional `tags` (up to 32). MiniPerf writes the query. |
| `window` | duration, `1m` | Lookback, 1ms to 24h. |
| `reducer` | unset | `min`, `max`, `mean` or `sum`. Needed with several series. |
| `label` | string, required | Source name that criteria match. Letters, digits, `_`, `.`, `-`, up to 100 characters, not starting with `.` or `-`. |
| `metric` | string, required | Signal name, same rules. Each `label` and `metric` pair is unique. |
| `unit` | `unspecified` | `count`, `seconds`, `milliseconds`, `percent`, `ratio`, `bytes/s` or `unspecified`. It describes the number and does not rescale it. |
| `interval` | duration, `5s` | Wait between polls, 1ms to 24h. Polls of one signal never overlap. |
| `timeout` | duration, `5s` | Deadline of one poll, 1ms to 120s. |
| `logging` | boolean, `false` | Writes `monitor-LABEL-METRIC.csv` to the results directory. |

## Limits and errors

- A missing, stale, partial or malformed answer is a gap. A required criterion (the default) then fails.
- Redirects are refused. Server messages are never printed.
- A monitor accepts up to 256 signals per run.
- A response is limited to 1 MiB and 1,000 series.
- Raw InfluxQL, raw Flux and InfluxDB 3 are not supported.
- A credential setting needs `--allow-monitor influxdb`.

## Related

- [InfluxDB and Elasticsearch](ref-modules.html#influxdb-and-elasticsearch)
- [InfluxDB reporter](../../../../docs/influxdb-reporter.md) sends results to InfluxDB. It is a different part.
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
