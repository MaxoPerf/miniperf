# install-checker service: verify tools before a run

Checks that the test tools you need are installed, or installs managed copies, then ends without running the load. Use it to prepare a machine or a CI image.

The example needs k6 on this machine or network access to fetch it.

<!-- file: install-checker.yaml -->
```yaml
services:
  - module: install-checker
modules:
  install-checker:
    include: [k6]
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
miniperf install-checker.yaml
```

The log shows `k6:` with its version and source, then `Tool checks completed`. No workload runs, so `sample.jtl` is not needed.

The `-install-tools` option adds this service to a file that does not list it.

## Settings

Set these under `modules.install-checker`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `include` | list or comma-separated string, all | Checks only these names. |
| `exclude` | list or comma-separated string, empty | Skips these names. Exclusions win. |
| `offline` | boolean, `false` | No downloads. `MINIPERF_DISABLE_DOWNLOADS` has the same effect. |

The built-in names are `k6`, `jmeter`, `java`, `vegeta`, `mocha`, `newman`, `pytest`, `robot`, `locust` and `molotov`, plus module aliases for them and installers from `settings.plugins`. Each tool reads its own `modules.NAME` settings, such as `path` and `cache-dir`.

## Limits and errors

- A failed check, an unknown name in `include` or an empty selection fails with exit 1 and lists the failures.
- A successful check exits 0 without starting any other service, executor or reporter.

## Related

- [Services at a glance](../../../../docs/services.md)
- [Service settings](ref-modules.html#service-settings)
