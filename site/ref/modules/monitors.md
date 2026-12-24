# Monitors

A monitor reads a signal while the load runs: a counter of the load generator or a metric of the system under test. A rule on the signal can fail the run even when every request passes.

A part is selected by its name as a list key. A journey lists it under `monitors`. A Workload file lists it under the monitoring service:

```yaml
# part of a file
services:
  - module: monitoring
    local:
      - {metrics: [cpu, mem]}
```

A Workload run with the default configuration reads `local` counters. A journey has no monitor until you add one.

`local`, `graphite` and `server-agent` take a `metrics` list and only their plain name. The other sources define one `metric` per row, and in a Workload file `miniperf:NAME` means the same as `NAME`. A journey takes the plain name only. A plugin adds its own source as `plugin:NAME`, which needs `--allow-monitor plugin:NAME`. See [write a monitor plugin](../../guides/monitor-extension.md).

`--allow-monitor NAME` is also required for `command`, `ssh` and any row that reads a credential from a variable.

`criteria` next to the source lists sets the rules, and a breach exits 3. `include`, `derived` and `replay` share settings, combine two signals and save readings for offline checks. See [fail a run on a server metric](../../guides/monitor-criteria.md).
