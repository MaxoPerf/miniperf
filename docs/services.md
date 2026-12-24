# Local services

Use `virtual-display` when local processes need an X display and `appium` when a test needs a local Appium 1.x server. Install the service executables on the machine that runs miniperf. Each process starts before workload execution and stops during session teardown, including when a workload fails.

```yaml
services:
  - module: virtual-display
    width: 1280
    height: 720
  - module: appium

modules:
  virtual-display:
    path: /usr/bin/Xvfb
  appium:
    path: /opt/appium/node_modules/.bin/appium
    port: 4723
    timeout: 30s
```

## Combine repeated declarations

MiniPerf starts one instance per configured alias for the services `install-checker`, `monitoring`, `virtual-display`, `jmx-rampup` and `proxy2jmx`, and the reporters `console`, `influxdb-reporter` and `maxoperf`. This also applies when several configuration files add entries to the same list.

```yaml
services:
  - module: virtual-display
    width: 800
  - module: virtual-display
    height: 600
    runAt: local
```

This starts a single 800 × 600 display on local runs. MiniPerf keeps the first position, merges nested mappings, appends lists and uses the last scalar value, including the provisioning choice. It checks placement after merging. Two different aliases for the same reporter remain independent. Other declarations, such as two shell services, keep their individual lifecycle calls.

## Virtual display

The default screen is 1024 × 768 with 24-bit color. Xvfb chooses an available display number and reports it over its readiness pipe. Local workloads inherit that number in `DISPLAY`. TCP listening is disabled. Shutdown restores the previous value. One display service can own `DISPLAY` in a miniperf process at a time. Windows emits a warning and continues without creating a display.

## Appium

The default executable is `appium` on `PATH`. The service binds to `127.0.0.1`, defaults to port 4723 and allows 30 seconds for startup. Miniperf waits for the child's listener announcement and then checks `/wd/hub/status`. A missing executable, a bind failure, a readiness timeout or an unexpected process exit fails the run. On POSIX, teardown signals the owned process group.

The local qualification covers Appium **1.22.0** server startup, status and shutdown on Linux. A device session also requires a working driver and device or emulator. Automatic tool installation, saved Appium log files, Android device sessions and Appium 2.x/3.x fall outside this qualification.

## Android emulator

List `android-emulator` in `services` and supply the name of an installed AVD.

```yaml
services:
  - module: android-emulator
    runAt: local
modules:
  android-emulator:
    path: /opt/android-sdk/emulator/emulator
    avd: test_pixel
    timeout: 90
```

With a configured path, the SDK root is two directories above the emulator executable. With the path omitted, miniperf uses `$ANDROID_HOME/tools/emulator`. Preparation runs `-list-avds`. The service starts the selected AVD with `-avd` and uses `-report-console` on loopback to learn its ADB serial. It checks `adb shell getprop sys.boot_completed` until the command prints `1`. The default timeout is 30 seconds. Miniperf prefers the SDK’s `platform-tools/adb` and otherwise uses `adb` on `PATH`. Workloads inherit the selected SDK and `ANDROID_SERIAL`. Shutdown restores the environment, stops the launched emulator process, and retains nonempty `emulator-<avd>.out` and `.err` logs. A mismatched `run-at` skips the service. [Android emulator options](https://developer.android.com/studio/run/emulator-commandline) · [ADB device selection](https://developer.android.com/tools/adb)

The POSIX subprocess tests use fixture executables for discovery, readiness and teardown. A real AVD boot remains unverified.

## Other service names

| Service | Local behavior |
| --- | --- |
| `shellexec` | Runs configured lifecycle commands from an explicitly authored local configuration. |
| `monitoring` | Samples local counters, a [Graphite source](https://miniperf.io/library/ref-modules.html#graphite-series), a [ServerAgent peer](https://miniperf.io/library/ref-modules.html#serveragent-peers) and the [query and command sources](monitoring-sources.md). |
| `pip-install` | Installs Python packages before workloads start. See the [package and directory options](services-pip-install.md). |
| `install-checker` | Checks built-in tools and installers from packages in `settings.plugins`. Use a configured executor alias to check its own settings. Select names such as `example:formatter` with `modules.install-checker.include` and `exclude`. Set `modules.install-checker.offline: true` to require local prerequisites. |
| `screenshoter`, `capturehar` | Emit a warning in local runs. Hosted artifact retrieval is unavailable. |
| `unpacker` | Extracts ZIP resources during preparation. See [ZIP resources](services-unpacker.md). |
| `jmx-rampup` | Polls a local authenticated ramp controller when `modules.jmx-rampup.enabled` is true. |
| `proxy2jmx` | Records Linux and Windows workload traffic through a MaxoPerf proxy recorder and writes simple and smart JMX. See [recorder configuration](services-proxy-recorder.md). |
