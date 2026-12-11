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

## Virtual display

The default screen is 1024 × 768 with 24-bit color. Xvfb chooses an available display number and reports it over its readiness pipe. Local workloads inherit that number in `DISPLAY`. TCP listening is disabled. Shutdown restores the previous value. One display service can own `DISPLAY` in a miniperf process at a time. Windows emits a warning and continues without creating a display.

## Appium

The default executable is `appium` on `PATH`. The service binds to `127.0.0.1`, defaults to port 4723 and allows 30 seconds for startup. Miniperf waits for the child's listener announcement and then checks `/wd/hub/status`. A missing executable, a bind failure, a readiness timeout or an unexpected process exit fails the run. On POSIX, teardown signals the owned process group.

The local qualification covers Appium **1.22.0** server startup, status and shutdown on Linux. A device session also requires a working driver and device or emulator. Automatic tool installation, saved Appium log files, Android device sessions and Appium 2.x/3.x fall outside this qualification.

## Other service names

| Service | Local behavior |
| --- | --- |
| `shellexec` | Runs configured lifecycle commands from an explicitly authored local configuration. |
| `monitoring` | Samples the supported local counters. |
| `pip-install` | Installs Python packages before workloads start. See the [package and directory options](services-pip-install.md). |
| `install-checker` | Checks built-in tools and installers from packages in `settings.plugins`. Select names such as `example:formatter` with `modules.install-checker.include` and `exclude`. Set `modules.install-checker.offline: true` to require local prerequisites. |
| `screenshoter`, `capturehar` | Emit a warning in local runs. Hosted artifact retrieval is unavailable. |
| `unpacker` | Extracts ZIP resources during preparation. See [ZIP resources](services-unpacker.md). |
| `android-emulator`, `jmx-rampup` | No built-in implementation. |
| `proxy2jmx` | Recorder sessions are unavailable. Import a script produced by an external recorder. |

## Run the native checks

Install Linux Xvfb, `xdpyinfo` and pytest to exercise display inheritance. From the miniperf checkout, the following commands also qualify a pinned Appium executable in a temporary directory. Appium package lifecycle scripts are disabled for the server-only check.

```sh
appium_dir=$(mktemp -d)
npm install --prefix "$appium_dir" --ignore-scripts --no-audit --no-fund appium@1.22.0
npm run build
MINIPERF_APPIUM_BINARY="$appium_dir/node_modules/.bin/appium" \
MINIPERF_TEST_PYTEST="$(command -v pytest)" \
node --test test/service-appium.test.mjs test/service-virtual-display.test.mjs
```

The version check reads the binary's reported version and the native server's response. The Xvfb checks connect two X clients, run a pytest workload, verify that a failed launch releases display ownership, and stop a live display to verify failure propagation.
