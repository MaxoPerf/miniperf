# screenshoter service: screenshots are not available locally

A compatibility name for older files that asked for hosted capture. A local run prints a warning and produces no screenshot, so keep it only to run such a file unchanged.

<!-- file: screenshoter.yaml -->
```yaml
services:
  - module: screenshoter
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf screenshoter.yaml
```

The log shows `WARNING: screenshoter requires hosted capture; no capture was produced` and the run completes.

## Settings

This service has no settings. The entry also accepts `runAt`.

## Limits and errors

- With a provisioning other than `local`, the service fails with `Hosted capture is unavailable for screenshoter`.

## Related

- [Compatibility-only and unsupported behavior](ref-modules.html#compatibility-only-and-unsupported-behavior)
