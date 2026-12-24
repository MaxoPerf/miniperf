# local monitor: CPU, memory and disk of the load generator

Reads counters of the machine that runs the load. Use it to tell a slow application from an exhausted load generator.

The example needs `node examples/engines/load-lab/server.mjs` (the target on port 8787).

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
  local:
    - label: generator
      metrics: [cpu, mem, disk-space]
      interval: 1s
      logging: true
  criteria:
    - {source: generator, metric: cpu, above: 90, policy: warn}
```

```sh
miniperf run shop.yaml --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. CPU above 90% only prints a warning here. `logging: true` also writes `local_monitoring_logs.csv`.

In a Workload file, put the same `local` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `metrics` | nonempty list, required | Counters to read, from the table below. |
| `label` | string, `local` | Source name that criteria match. |
| `interval` | duration, `1s` | Time between readings. Must be positive. |
| `logging` | boolean, `false` | Writes `local_monitoring_logs.csv`. |

Several `local` entries merge into one client. A later field replaces an earlier one, including `metrics`.

| Metric | Value | Needs |
| --- | --- | --- |
| `cpu` | percent busy across visible cores | |
| `mem` | percent used, against the cgroup v2 limit when it is smaller than the machine | |
| `disk-space` | percent unavailable on the results filesystem | |
| `engine-loop` | ratio of Node.js event loop use | a Workload run |
| `bytes-recv`, `bytes-sent` | bytes per second, all interfaces | Linux |
| `disk-read`, `disk-write` | bytes per second, block devices | Linux |
| `conn-all` | count of TCP, UDP and Unix sockets | Linux |

## Limits and errors

- An unknown metric name, or a Linux counter on another system, stops the run.
- A journey cannot read `engine-loop`: the run stops with `Engine loop monitoring requires a measured loop consumer`.
- A Workload run with the default configuration already reads local counters. `-n` skips the defaults.

## Related

- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
- [Example project: compare local counters, Graphite and ServerAgent](../../../../examples/integrations/monitoring/README.md)
