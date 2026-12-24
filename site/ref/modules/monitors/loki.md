# loki monitor: check a LogQL metric query

Polls Grafana Loki with a LogQL metric query while the load runs. Use it to fail a run on a number taken from logs.

The example needs Loki on port 3100 with `lag_ms` log fields, and `node examples/engines/load-lab/server.mjs` (the target on port 8787).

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
  loki:
    - label: orders
      metric: lag
      unit: milliseconds
      endpoint: http://127.0.0.1:3100
      query: 'max_over_time({app="orders"} | logfmt | unwrap lag_ms [1m])'
      reducer: max
  criteria:
    - {source: orders, metric: lag, above: 1s}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. For a token, use `tokenEnv` and add `--allow-monitor loki`.

In a Workload file, put the same `loki` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `endpoint` | URL, required | HTTPS, or HTTP on loopback, without credentials, query or fragment. A base URL or the `/api/v1` query route. |
| `query` | string, required | Numeric LogQL expression, up to 8,192 bytes. |
| `reducer` | unset | `min`, `max`, `sum` or `mean` to combine series, or `each` to judge every series. Without it, several series are a gap. |
| `tokenEnv` | variable name, unset | Variable that holds a bearer token. Needs `--allow-monitor loki`. |
| `tenant` | string, unset | One tenant, sent as `X-Scope-OrgID`. |
| `maxAge` | duration, `60s` | Oldest accepted sample. Whole seconds, 1s to 24h. |
| `range`, `step` | durations, unset | Set both to use `query_range`. Whole seconds, `range` a multiple of `step`, at most 1,000 points. The last point is used. |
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
- A response is limited to 1 MiB and 1,000 series, or 100 series with `each`.
- Only metric queries work. Raw log lines are not read.

## Related

- [Prometheus, Mimir and Loki](ref-modules.html#prometheus-mimir-and-loki)
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
