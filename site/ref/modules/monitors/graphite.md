# graphite monitor: poll series from a render endpoint

Polls the `/render` API of Graphite or a compatible server and records the last value of each series. Use it for application metrics that already reach Graphite.

The example needs the fixture `node examples/integrations/monitoring/server.mjs`, which serves a target and a render endpoint on port 8789.

<!-- file: shop.yaml -->
```yaml
version: 1
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8789/books
execution:
  - {scenario: shop, executor: http}
monitors:
  graphite:
    - label: application
      address: http://127.0.0.1:8789
      metrics: [books.active]
      interval: 1s
      logging: true
  criteria:
    - {source: application, metric: books.active, above: 500}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. `logging: true` writes `Graphite_logs_application.csv`.

In a Workload file, put the same `graphite` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `address` | string, required | Base URL of the server. A bare `host:port` means HTTP. A path prefix is kept and `/render` is added. |
| `metrics` | nonempty list, required | Target expressions. A criterion's `metric` must equal a returned series name. |
| `label` | string, from the address | Source name that criteria match. |
| `interval` | duration, `5s` | Time between queries, cut to whole seconds. |
| `timeout` | duration, `5s` | Deadline of one query, at least 1s. |
| `from` | duration, 1,000 times `interval` (5000s) | Start of the lookback window. |
| `until` | duration, `0s` | End of the window, counted back from now. |
| `logging` | boolean, `false` | Writes `Graphite_logs_LABEL.csv`, and `Graphite_series_LABEL.csv` for names a wildcard returns. |

## Limits and errors

- The address takes no credentials, query or fragment.
- A response is limited to 8 MiB.
- A failed query clears the cached values, warns and retries at the next interval.
- A series with only null values gives no reading. Values have the unit `unspecified`.

## Related

- [Find a slowdown with server metrics](../../../guides/monitoring.md)
- [Graphite series](ref-modules.html#graphite-series)
- [Example project: compare local counters, Graphite and ServerAgent](../../../../examples/integrations/monitoring/README.md)
