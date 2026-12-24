# dynatrace monitor: check a Dynatrace metric or DQL query

Queries Dynatrace while the load runs, with a metric selector or DQL. Use it to fail a run on what Dynatrace sees in the system under test.

The example needs `DT_TOKEN` in the environment, your environment ID in place of `abc12345`, a service named `checkout` that reports to the account, and `node examples/engines/load-lab/server.mjs` (the target on port 8787).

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
  dynatrace:
    - label: checkout
      metric: p95
      service: checkout
      preset: latency_p95
      queryKeyEnv: DT_TOKEN
      site: abc12345
      reducer: max
  criteria:
    - {source: checkout, metric: p95, above: 800ms}
```

```sh
miniperf run shop.yaml --allow-monitor dynatrace --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. A platform token takes a DQL time series query without `from:`, `to:` or `timeframe:`, and at most 100 records.

In a Workload file, put the same `dynatrace` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `site` | environment ID | Required unless `endpoint` is set. |
| `entitySelector` | string up to 500 characters, unset | Narrows a metric selector. Classic tokens only. |
| `query` | string up to 8,192 characters | The provider query. Give `query`, or `preset` with `service`. |
| `preset`, `service` | unset | `latency_p95`, `error_rate`, `cpu` or `memory` for one service name. |
| `queryKeyEnv` | variable name, required | Variable that holds the token. A `dt0s16.` platform token runs DQL. Another token runs a metric selector. |
| `endpoint` | URL, unset | Replaces the API base. HTTPS or loopback HTTP. Never with `site`. |
| `window` | duration, `5m` | Lookback, 1s to 24h. |
| `maxAge` | duration, same as `window` | Oldest accepted latest point, 1ms up to `window`. |
| `reducer` | unset | `min`, `max`, `sum`, `mean` or `each`. Needed with several series. |
| `label` | string, required | Source name that criteria match. Letters, digits, `_`, `.`, `-`, up to 100 characters, not starting with `.` or `-`. |
| `metric` | string, required | Signal name, same rules. Each `label` and `metric` pair is unique. |
| `unit` | `unspecified`, or the preset unit | `count`, `seconds`, `milliseconds`, `percent`, `ratio`, `bytes/s` or `unspecified`. It describes the number and does not rescale it. |
| `interval` | duration, `5s` | Wait between polls, 1ms to 24h. Polls of one signal never overlap. |
| `timeout` | duration, `5s` | Deadline of one poll, 1ms to 120s. A poll also ends after 15s. |
| `logging` | boolean, `false` | Writes `monitor-LABEL-METRIC.csv` to the results directory. |

## Limits and errors

- A missing, stale, partial or malformed answer is a gap. A required criterion (the default) then fails.
- Redirects are refused. Server messages are never printed.
- A monitor accepts up to 256 signals per run.
- One poll is limited to 2 MiB, 1,024 series and 50,000 points, or 100 series with `each`.
- Every series needs a fresh latest point.
- Tested against simulated responses only, not a live account.

## Related

- [Datadog, Dynatrace and New Relic](ref-modules.html#datadog-dynatrace-and-new-relic) and [APM presets](ref-modules.html#apm-presets)
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
