# capturehar service: HAR capture is not available locally

A compatibility name for older files that asked for hosted capture. A local run prints a warning and produces no HAR file, so keep it only to run such a file unchanged.

<!-- file: capturehar.yaml -->
```yaml
services:
  - module: capturehar
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf capturehar.yaml
```

The log shows `WARNING: capturehar requires hosted capture; no capture was produced` and the run completes.

## Settings

This service has no settings. The entry also accepts `runAt`.

## Limits and errors

- With a provisioning other than `local`, the service fails with `Hosted capture is unavailable for capturehar`.

## Related

- [Compatibility-only and unsupported behavior](ref-modules.html#compatibility-only-and-unsupported-behavior)
