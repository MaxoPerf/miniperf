# shellexec service: run shell commands around a test

Runs your shell commands at set points of a run. Use it to start a target, load test data or clean up.

<!-- file: shellexec.yaml -->
```yaml
services:
  - module: shellexec
    prepare: echo preparing
    postProcess: echo "exit code $MINIPERF_EXIT_CODE"
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf shellexec.yaml
```

The log shows `preparing` before the replay and `exit code 0` after it.

## Settings

Each stage takes a command string, a mapping or a list of either.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `prepare`, `startup`, `shutdown`, `postProcess` | command, unset | Run once at that stage. |
| `check` | command, unset | Runs during the run, at the session check interval (`settings.checkInterval`, `100ms`). |
| `command` | string, required in a mapping | The shell command. |
| `cwd` | path, the project folder | Working directory. `artifacts-dir` means the artifacts directory. |
| `env` | mapping, empty | Added to the environment. |
| `out`, `err` | path, unset | Appends the output to a file. |
| `background` | boolean, `false` | Does not wait. Output goes to `shellexec_STAGE_N.out` and `.err` in artifacts unless set. |
| `ignoreFailure` | boolean, `false` | A nonzero exit does not fail the run. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |
| `modules.shellexec.defaultCwd` | path, unset | `cwd` for tasks without one. |
| `modules.shellexec.env` | mapping, empty | Added to every task. A task's `env` wins. |

## Limits and errors

- The configuration must come from local files you wrote. A URL as configuration is refused.
- A foreground command that exits nonzero fails the run.
- Every command reads `MINIPERF_ARTIFACTS_DIR`. `shutdown` and `postProcess` commands also read `MINIPERF_EXIT_CODE` and `MINIPERF_STOPPING_REASON`.
- Background commands still running are stopped at the end of the run.

## Related

- [Run a service, a command or a whole workload](../../../guides/services.md#run-a-service-a-command-or-a-whole-workload)
- [Service settings](ref-modules.html#service-settings)
