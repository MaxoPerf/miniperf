# ssh monitor: read a number from a remote host

Runs a program on another host over SSH and reads the number it prints. Use it when the signal exists only on that host.

The example needs `node examples/engines/load-lab/server.mjs` (the target on port 8787), a host you may log in to, a program there that prints a number, and local `known_hosts` and key files. Replace the host, user and paths.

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
  ssh:
    - label: orders
      metric: lag
      unit: milliseconds
      host: 127.0.0.1
      user: reader
      knownHosts: /home/reader/.ssh/known_hosts
      identity: /home/reader/.ssh/id_ed25519
      command: [/usr/local/bin/queue-lag-ms, orders]
  criteria:
    - {source: orders, metric: lag, above: 1s}
```

```sh
miniperf run shop.yaml --allow-monitor ssh --output results
```

The run exits 3 when the number breaches the rule or cannot be read. `results/monitor-results.json` counts the failed polls.

In a Workload file, put the same `ssh` list under an entry with `module: monitoring` in `services`.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `host` | host name or IP, required | Target host. |
| `user` | string, required | Login user. |
| `port` | 1 to 65535, `22` | SSH port. |
| `knownHosts` | absolute local path, required | Host keys to trust. Checking is strict. |
| `identity` | absolute local path, unset | Private key. Without it the agent in `SSH_AUTH_SOCK` is used. |
| `bastion` | mapping, unset | One jump host: `host`, and optional `port` (22), `user`, `knownHosts` and `identity`, which default to the target's. |
| `command` | list, required | Absolute remote program, then its arguments. |
| `field` | string, unset | Numeric property of the printed JSON object. |
| `reducer` | `each`, unset | Judges each property of a printed JSON object on its own, up to 100. |
| `label` | string, required | Source name that criteria match. Letters, digits, `_`, `.`, `-`, up to 100 characters, not starting with `.` or `-`. |
| `metric` | string, required | Signal name, same rules. Each `label` and `metric` pair is unique. |
| `unit` | `unspecified` | `count`, `seconds`, `milliseconds`, `percent`, `ratio`, `bytes/s` or `unspecified`. It describes the number and does not rescale it. |
| `interval` | duration, `5s` | Wait between polls, 1ms to 24h. Polls of one signal never overlap. |
| `timeout` | duration, `5s` | Deadline of one poll, 1ms to 120s. |
| `logging` | boolean, `false` | Writes `monitor-LABEL-METRIC.csv` to the results directory. |

## Limits and errors

- The client is `/usr/bin/ssh` in batch mode with no forwarding and no user configuration.
- The remote host needs a POSIX login shell, `/bin/sh` and GNU `/usr/bin/timeout`. Behind a bastion it also needs `/bin/cat`, and the bastion needs TCP forwarding.
- Key paths use only letters, digits and `_ . + @ / -`.
- Output is limited to 64 KiB. Windows is not supported.

## Related

- [Local and SSH commands](ref-modules.html#local-and-ssh-commands)
- [Connect a monitoring source](../../../../docs/monitoring-sources.md): one example per source and troubleshooting.
- [Fail a run on a server metric](../../../guides/monitor-criteria.md)
- [Criteria fields](ref-modules.html#monitoring-criteria) and [collection limits](ref-modules.html#collection-limits)
