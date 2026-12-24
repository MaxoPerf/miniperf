# android-emulator service: boot an Android virtual device

Starts an existing Android virtual device, waits for it to boot and stops it after the run. Use it for tests that need a fresh emulator.

The example needs the Android SDK, `ANDROID_HOME` and a virtual device named `test_pixel`.

<!-- file: android-emulator.yaml -->
```yaml
services:
  - module: android-emulator
modules:
  android-emulator:
    avd: test_pixel
    timeout: 90s
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf android-emulator.yaml
```

MiniPerf lists the virtual devices, boots this one and sets `ANDROID_SERIAL` for the workload. Without the SDK it fails and asks for `modules.android-emulator.path` or `ANDROID_HOME`.

## Settings

Set these under `modules.android-emulator`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `avd` | string, required | Name of the virtual device. No slashes. |
| `path` | string, `$ANDROID_HOME/tools/emulator` | The emulator executable. When set, the SDK root is two folders above it. |
| `timeout` | duration, `30s` | Time allowed to list devices and to boot. |

The entry also accepts `runAt`. MiniPerf uses the SDK's `platform-tools/adb`, else `adb` on `PATH`. Emulator output goes to `emulator-AVD.out` and `.err` in artifacts when not empty.

## Limits and errors

- A device that does not report `sys.boot_completed` in time fails the run.
- An emulator that exits during the run fails it.
- A boot of a real virtual device is not yet verified.

## Related

- [Android emulator service](../../../../docs/services.md#android-emulator)
