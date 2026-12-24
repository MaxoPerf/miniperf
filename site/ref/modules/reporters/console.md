# console reporter: live view in the terminal

Shows the live run in the terminal and a closing summary. It is on by default, and you set it up to choose plain text, filter outcomes or turn it off.

<!-- file: console.yaml -->
```yaml
modules:
  console:
    mode: plain
    filter: all
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
reporting:
  - module: console
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf console.yaml
```

MiniPerf prints one row per second and a result block instead of the full-screen dashboard.

## Settings

Set these under `modules.console`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `disable` | boolean, `false` | Turns the live view off. |
| `mode` | string, unset | `plain` prints rows. Otherwise a terminal gets the dashboard and a pipe gets rows. |
| `filter` | `all`, `passed`, `failed_error_code` or `failed_assertion`, `all` | Outcomes the view starts with. It does not change the verdict or saved results. |

`--exclude-failed-transactions` sets `filter: passed`. `--quiet` turns the view off. The view does not need a `reporting` entry. It stays off when the file's `console` entries all have a `runAt` that does not match.

## Limits and errors

- Local provisioning only.
- An unknown `filter` value fails the run.

## Related

- [Terminal output](../../../../docs/terminal.md)
- [Reporters](ref-modules.html#reporters)
