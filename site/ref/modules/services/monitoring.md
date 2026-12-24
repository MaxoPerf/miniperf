# monitoring service: collect system and server metrics

Collects counters from this machine or from monitoring systems while the load runs, and can fail the run on them. Use it to see whether the generator or the target was the limit.

The example replays a small results file and reads this machine's CPU and memory.

<!-- file: monitoring.yaml -->
```yaml
services:
  - module: monitoring
    local:
      - metrics: [cpu, mem]
        interval: 1s
        logging: true
    criteria:
      - {source: local, metric: mem, above: 99, policy: warn}
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf monitoring.yaml
```

The run passes, lists the check `Monitor local.mem > 99` as `ok`, and writes `local_monitoring_logs.csv` to the artifacts directory.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `local` | list, bundled entry | Counters of this machine. All `local` entries merge and later fields win. |
| `local[].metrics` | nonempty list, required | `cpu`, `mem`, `disk-space`, `engine-loop`, and on Linux `bytes-sent`, `bytes-recv`, `disk-read`, `disk-write`, `conn-all`. |
| `local[].label` | string, `local` | Source name. |
| `local[].interval` | duration, `1s` | Time between readings, above 0. |
| `local[].logging` | boolean, `false` | Writes a CSV file. |
| `graphite`, `server-agent` | list, unset | One client per entry. |
| `prometheus`, `mimir`, `loki`, `influxdb`, `elasticsearch`, `datadog`, `dynatrace`, `newRelic`, `command`, `ssh` | list, unset | One signal per entry. A plugin source is listed by its ID. |
| `criteria` | list, unset | Checks with `source`, `metric`, one of `above`, `below`, `atLeast`, `atMost`, and `for`, `window`, `reducer`, `grace`, `when`, `maxGap`, `required` (`true`), `policy` (`fail`, or `stop`, `warn`). |
| `derived` | list, unset | New signals: `label`, `metric`, `unit`, `op` (`ratio`, `difference`, `sum`) and `of`, two `{source, metric}` pairs. Up to 100. |
| `replay` | boolean, `false` | Records checks and readings in `monitor-replay.json`. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |

The bundled entry reads `cpu`, `mem`, `disk-space` and `engine-loop`, plus the Linux counters on Linux. `modules.monitoring` has no settings.

## Limits and errors

- A service needs at least one source and accepts up to 256 query and command signals, each with a unique `label` and `metric`.
- An unsupported source or metric fails the run.
- Query and command monitors need a grant, such as `--allow-monitor command`, when they run a command or use a credential.
- Monitor criteria need local provisioning. Hosted runs refuse them.
- `monitor-results.json` is written only when query or command sources ran.

## Related

- Source pages: [local](ref-monitor-local.html), [Graphite](ref-monitor-graphite.html), [ServerAgent](ref-monitor-server-agent.html), [Prometheus](ref-monitor-prometheus.html), [command](ref-monitor-command.html).
- [Monitoring criteria](ref-modules.html#monitoring-criteria) and [monitoring sources](../../../../docs/monitoring-sources.md).
- [Find a slowdown with server metrics](../../../guides/monitoring.md)
