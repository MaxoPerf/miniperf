# pip-install service: install Python packages before a run

Installs the Python packages a test needs into a separate folder before the load starts. Use it for Python based tests on a fresh machine.

The example needs `python3` with pip (`python` on Windows). A missing package is downloaded from your pip index.

<!-- file: pip-install.yaml -->
```yaml
services:
  - module: pip-install
    packages:
      - requests>=2.31
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf pip-install.yaml
```

The run completes. MiniPerf installs `requests` only when the interpreter does not already satisfy the requirement.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `packages` | list, empty | Requirements, wheel paths, URLs or `{name, version}` mappings. |
| `temp` | boolean, `true` | `true` installs to `python-packages/VERSION` in artifacts. `false` reuses `~/.miniperf/python-packages/VERSION`. |
| `modules.pip-install.temp` | boolean, `true` | Same for all entries. The entry wins. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |

`PYTHONPATH` of the run includes these folders after your own entries.

## Limits and errors

- The configuration must come from local files you wrote.
- A missing interpreter, missing pip or a failed package listing stops the run. A failed `pip install` warns and the run continues.
- A pinned entry without a name is skipped with a warning, together with the rest of the install.
- Installs are constrained to `setuptools==79.0.1`.
- With `MINIPERF_DISABLE_DOWNLOADS` set, pip runs with `--no-index`.
- On Linux and macOS, the temporary folder is removed after the run.

## Related

- [pip-install reference](../../../../docs/services-pip-install.md): offline installs and version matching.
