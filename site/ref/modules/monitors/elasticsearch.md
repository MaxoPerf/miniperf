# elasticsearch monitor: count or aggregate documents

Searches recent Elasticsearch documents while the load runs and returns a count or an aggregate. Use it to fail a run on error logs or a numeric field.

The example needs Elasticsearch on port 9200 with `checkout-*` indexes that hold current documents, and `node examples/engines/load-lab/server.mjs` (the target on port 8787).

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
  elasticsearch:
    - label: checkout
      metric: errors
      unit: count
      endpoint: http://127.0.0.1:9200
      index: 'checkout-*'
      query:
        term: {level.keyword: ERROR}
  criteria:
    - {source: checkout, metric: errors, above: 10}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. For an API key, use `apiKeyEnv` and add `--allow-monitor elasticsearch`.

In a Workload file, put the same `elasticsearch` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `endpoint` | URL, required | HTTPS, or HTTP on loopback, without credentials, query or fragment. |
| `index` | string, required | Lowercase index, data stream or pattern. |
| `timeField` | string, `@timestamp` | Time field for the window. |
| `window` | duration, `1m` | Lookback, whole seconds up to 24h. |
| `query` | mapping with one clause, unset | Query DSL filter, up to 64 KiB. |
| `aggregation` | `count` | `count`, `min`, `max`, `avg`, `sum` or `percentile`. |
| `field` | string | Required for every aggregation except `count`, which takes none. |
| `percentile` | 0 to 100 | Required with `percentile`, not allowed otherwise. |
| `groupBy` | string, unset | Field for terms buckets. |
| `reducer` | unset | `min`, `max`, `mean` or `sum` across buckets. Needed with several buckets. |
| `apiKeyEnv` | variable name, unset | Variable that holds the encoded API key. |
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
- A response is limited to 1 MiB and 1,000 buckets. Unfinished shards or cut buckets are a gap.
- An ungrouped count with no documents is 0. Other empty results are a gap.
- The newest matching document must lie within the window and at most 5s ahead of the local clock.
- OpenSearch is not verified.

## Related

- [InfluxDB and Elasticsearch](ref-modules.html#influxdb-and-elasticsearch)
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
