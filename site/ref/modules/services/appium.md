# appium service: start a local Appium server

Starts an Appium 1.x server for the run and stops it afterwards. Use it when a test drives a mobile app or device on this machine.

The example needs `appium` on `PATH`. A device session also needs a driver and a device or emulator.

<!-- file: appium.yaml -->
```yaml
services:
  - module: appium
modules:
  appium:
    port: 4723
    timeout: 30s
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf appium.yaml
```

MiniPerf waits for the server to announce its listener and answer `/wd/hub/status`, then runs the workload. Without Appium the run fails with `Appium failed: spawn appium ENOENT`.

## Settings

Set these under `modules.appium`. The entry under `services` accepts only `module`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `path` | string, `appium` | The executable. |
| `addr` | string, `127.0.0.1` | Only this address is accepted. |
| `port` | integer, `4723` | 1 to 65535. |
| `timeout` | duration, `30s` | Startup limit, up to 120 s. |

## Limits and errors

- A missing executable, a busy port, a startup timeout or an unexpected exit fails the run.
- Appium 2 and 3 are not verified. MiniPerf checks the Appium 1.x status path.

## Related

- [Local services](../../../../docs/services.md#appium)
