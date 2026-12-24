# local provisioner: run load on this machine

Runs every execution in MiniPerf on this machine. It is the default.

<!-- file: local.yaml -->
```yaml
provisioning: local
modules:
  local:
    capacity: 1
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf local.yaml
```

The two executions run one after the other and the run completes.

## Settings

Set these under `modules.local`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `capacity` | positive integer or 0, unset | Most execution entries running at once. Unset or 0 means no limit. |
| `sequential` | boolean, `false` | Same as `capacity: 1`. The `-sequential` option sets it. |

The limit counts execution entries, not virtual users. An execution with no `executor` uses `jmeter`.

## Limits and errors

- Another `capacity` value fails the run.
- More than one generated Safari scenario needs `capacity: 1`.

## Related

- [Provisioning](ref-modules.html#provisioning)
- [Execution fields](ref-workload.html#execution-fields)
