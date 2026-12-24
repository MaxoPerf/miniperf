# command monitor: read a number from a local program

Runs a local program at each poll and reads the number it prints. Use it for a signal that no other monitor reaches.

The example needs a POSIX system with `/usr/bin/printf` and `node examples/engines/load-lab/server.mjs` (the target on port 8787).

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
  command:
    - label: orders
      metric: lag
      unit: milliseconds
      command: [/usr/bin/printf, '%s', '120']
  criteria:
    - {source: orders, metric: lag, above: 1s}
```

```sh
miniperf run shop.yaml --allow-monitor command --output results
```

The run passes with exit code 0 and writes `results/monitor-results.json` with each check and the count of polls. A breach exits 3. Change `'120'` to `'1001'` to see the breach. `--allow-monitor command` allows every command monitor of the run, so review the programs first.

In a Workload file, put the same `command` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `command` | list of 1 to 128 strings, required | Program, then one argument per item, up to 64 KiB. A bare name is found on `/usr/bin:/bin`. |
| `field` | string, unset | Reads this numeric property of the JSON object the program prints. Dots are literal. |
| `reducer` | `each`, unset | The program prints a JSON object of numbers, and each property is its own series. |
| `label` | string, required | Source name that criteria match. Letters, digits, `_`, `.`, `-`, up to 100 characters, not starting with `.` or `-`. |
| `metric` | string, required | Signal name, same rules. Each `label` and `metric` pair is unique. |
| `unit` | `unspecified` | `count`, `seconds`, `milliseconds`, `percent`, `ratio`, `bytes/s` or `unspecified`. It describes the number and does not rescale it. |
| `interval` | duration, `5s` | Wait between polls, 1ms to 24h. Polls of one signal never overlap. |
| `timeout` | duration, `5s` | Deadline of one poll, 1ms to 120s. |
| `logging` | boolean, `false` | Writes `monitor-LABEL-METRIC.csv` to the results directory. |

## Limits and errors

- No shell runs, and shell programs such as `sh` or `bash` are refused.
- The program runs in `/` with `LC_ALL=C`, a fixed `PATH` and none of your variables.
- It must exit 0 and print at most 64 KiB to stdout and stderr together. A timeout kills its process group.
- Windows is not supported.
- With `reducer: each`, one signal holds 1 to 100 series.

## Related

- [Local and SSH commands](ref-modules.html#local-and-ssh-commands)
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
