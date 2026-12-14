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

MiniPerf starts one instance per configured alias for the services `install-checker`, `monitoring`, `virtual-display`, `jmx-rampup` and `proxy2jmx`, and the reporters `console`, `influxdb-reporter` and `blazemeter`. This also applies when several configuration files add entries to the same list.

```yaml
services:
  - module: virtual-display
    width: 800
  - module: virtual-display
    height: 600
    runAt: local
```

This starts a single 800 × 600 display on local runs. MiniPerf keeps the first position, merges nested mappings, appends lists and uses the last scalar value, including the provisioning choice. It checks placement after merging. Two different aliases for the same reporter remain independent. Other declarations, such as two shell services, keep their individual lifecycle calls.

## Provisioning scope and final statistics

Set `runAt` or `run-at` on a built-in service or reporter entry to select the provisioning name written in the project. This includes custom names mapped to a built-in provisioning class. The runner checks the scope before starting shell commands, applying pass/fail criteria, or writing reports. An explicitly scoped console reporter also controls whether this run opens the terminal display.

```yaml
provisioning: local
services:
  - module: shellexec
    runAt: local
    prepare: echo preparing
reporting:
  - module: final-stats
    runAt: local
    summary-labels: true
    failed-labels: true
    test-duration: true
    dump-xml: stats.xml
```

Local performance runs show elapsed run time and a sorted summary of request labels by default. Each label includes its status, success percentage, mean response time in seconds and recorded error messages. `failed-labels: true` also prints a count for each label with failures. A historical sample with an unavailable verdict or timing retains that uncertainty in the summary. Set `summary-labels: false` or `test-duration: false` to suppress the corresponding log output. The XML export records the interval between the first and last observed transaction seconds independently of wall-clock duration.

With `settings.aggregator: functional-consolidator`, FinalStatus counts functional cases, including skips and setup errors. The default `report-tests: failed` prints failed and broken cases with the available native diagnostics. Use `report-tests: all` for one status line per case and `print-stacktrace: false` to suppress the reporter’s stacktrace blocks in that mode. The bundled local pytest executor records native exit 1 alongside reported failed or broken cases in functional mode. With no failing criterion, that completed run exits 0. A triggered failure criterion exits 3. Collection failures, missing results and abnormal process exits still fail the run. Native case events carry up to 16,384 characters of redacted stacktrace when their result source supplies one.

An attached `cloud` run reads named label summaries and the `ALL` row from the completed provider aggregate report. An unavailable failure count or timing stays unavailable. XML includes the master report URL. The provider aggregate lacks the observed first and last interval timestamps, so the cloud XML omits that span. A cloud `dump-csv` uses the selected master’s table export, sends the output filename stem and writes the returned tables under the requested local path. Shared artifact redaction applies to exported text and sensitive CSV columns. A detached run has no final report to export.

## Separate test cases from CI criteria

Add this reporting section to a functional workload, such as the [repeated Mocha suite](executors.md#repeat-a-mocha-suite). The two XML files answer different questions. Open `cases.xml` to see which tests failed or skipped. Open `gates.xml` to see which criteria failed CI.

```yaml
reporting:
  - module: final-stats
    dumpCsv: stats.csv # Summarize measured transactions.
  - module: passfail
    criteria: [fail>0] # Exit with code 3 for a failed assertion.
  - module: junit-xml
    filename: cases.xml # One row per functional case.
  - module: junit-xml
    filename: gates.xml
    dataSource: pass-fail # Only CI criteria go in this file.
```

With two passes over one success, one failed assertion and one pending test, expect six cases, four measured transactions and one triggered criterion. A triggered criterion appears as a JUnit error. A case with an unknown verdict also produces an error. When a case has no measured duration, MiniPerf omits its `time` attribute and the suite duration. A measured zero still appears as zero.

## Send transaction metrics to InfluxDB

This example replays a local JMeter CSV named `data.jtl` into an existing InfluxDB 1.x database. Replace the host, port and database with your own settings. Run `miniperf run.yaml`.

```yaml
settings:
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 99.9]
  influxdb-reporter:
    host: 127.0.0.1
    port: 8086
    database: results
    measurement: perf
execution:
  - executor: external-results-loader
    dataFile: data.jtl
    scenario: {}
reporting:
  - module: influxdb-reporter
    application: shop
    sendData: true
```

MiniPerf pings the server before starting the workload. It checks for closed seconds on the first reporting tick and every 30 seconds afterward, then flushes remaining points at shutdown. Late arrivals replace the affected series at the original second with updated totals. Connection and write failures fail the run. Each request has a 30-second timeout.

For JTL replay, the cumulative concurrency measurement preserves the peak in the reported window. An open second cannot change a previously closed window.

Filter on `application=shop` and the transaction label. `status=all` includes the count, mean response time in seconds and configured percentiles. Use `status=ok` for successes and `status=ko` for failures grouped by response code and message. The latest second in each batch carries nonzero cumulative received bytes (`rb`) and active users (`meanAT`) under `transaction=all`.

Set `percentiles: false` on the reporting entry if the source lacks a histogram. Set `sendData: false` or `send-data: false` to skip both ping and writes. Keep credentials outside version control and use `https: true` for remote servers.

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
| `monitoring` | Samples local counters, a [Graphite source](monitoring-graphite.md), and a [ServerAgent peer](monitoring-server-agent.md). |
| `pip-install` | Installs Python packages before workloads start. See the [package and directory options](services-pip-install.md). |
| `install-checker` | Checks built-in tools and installers from packages in `settings.plugins`. Use a configured executor alias to check its own settings. Select names such as `example:formatter` with `modules.install-checker.include` and `exclude`. Set `modules.install-checker.offline: true` to require local prerequisites. |
| `screenshoter`, `capturehar` | Emit a warning in local runs. Hosted artifact retrieval is unavailable. |
| `unpacker` | Extracts ZIP resources during preparation. See [ZIP resources](services-unpacker.md). |
| `jmx-rampup` | Polls a local authenticated ramp controller when `modules.jmx-rampup.enabled` is true. |
| `proxy2jmx` | Records Linux and Windows workload traffic through the selected account’s proxy and retrieves simple and smart JMX. See [recorder configuration](services-proxy-recorder.md). |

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

## JMeter ramp updates

List `jmx-rampup` in `services` and set `enabled: true` in its module settings. Set `rampup_addr` to a loopback address, `rampup_port` to the controller port and `rampup_pass` to its shared authentication key. The default destination is localhost port 6000. The Python multiprocessing peer sends a protocol 4 or 5 dictionary containing numeric `concurrency`, `ramp_up_duration` in minutes and `ramp_up_steps`. A zero duration requests an immediate target. With positive duration and zero steps, each step changes the target by one user.

The service begins from the last observed group thread count for the first registered JMeter executor and sends the same requested property value to each local JMeter process. A run-owned init file sets `BM_CTG_Steps` to 1 and `BM_CTG_TargetLevel` to the selected integer. A Concurrency Thread Group can read the latter as `${__P(BM_CTG_TargetLevel,1)}`. A fixed thread count retains its configured value. The local service polls every half second, coalesces overdue stages, bounds commands at 100,000 users or steps and records delivered goals in `rampup.out`. A rejected peer stops polling and records its error in `rampup.err`. Python transport and authentication plus a real JMeter 5.6.3 property-bound group were exercised on Linux x64. Managed controller interoperability and simultaneous multi-engine load changes remain unqualified.

A controller can cancel the remaining ramp stages by sending a zero concurrency target. JMeter keeps the last delivered value. An idle poll leaves the original schedule in place.

## Cloud provider reads

With `provisioning: cloud`, the BlazeMeter client can attempt an existing-test lookup up to ten times and a master-status read up to five times. Backoff begins at one second, grows by a factor of 1.5, and includes up to 25% jitter. These reads retry transport failures, HTTP errors including 403 and 429, malformed JSON, and provider error envelopes. A permanent authorization error can therefore take several attempts to surface. Cancelling the run interrupts the pending read or wait.

The aggregate and error reports each allow one additional attempt after `modules.cloud.timeout` (30 seconds by default). This setting also bounds each read attempt. Full master details, thresholds and CSV downloads each use one attempt. Run starts, cancellations and external data submissions are sent once per operation.

Each final `labels_bulk` interval includes `hstRt` when every transaction in the interval has a measured response-time bin. The value is a base64-encoded compressed HdrHistogram V2 in milliseconds, with three significant figures and a one-hour recording ceiling. Values above one hour enter the ceiling bin for this field. Raw timing sums and maxima retain their original range. An interval from a saved report can have complete scalar timings and no distribution. The reporter then sends its measured timings and omits `hstRt`. It also omits summary percentiles when the label's combined distribution is incomplete.

## Save failed transactions for a reporting session

Enable `modules.blazemeter.generateFailedTransactions` to write `failed_transactions.json` in the run’s artifact directory. The option defaults to false. The older spelling `generate-failed-transactions` also works. Use one spelling per mapping.

For a JMeter XML transaction, inspect `errors[].urls` to see which direct HTTP children failed with the parent response code. Repeating the same URL within a transaction counts once. Two failed transactions can count the same URL twice. The reader keeps up to 1,024 distinct redacted URLs per failed transaction. Redaction can merge different paths. CSV reports omit the child records needed for this breakdown.

For a functional run with an existing BlazeMeter session, set `BZA_SESSION_ID` and `BZA_SESSION_TOKEN` in your environment. Put a pytest suite under `tests` and run `miniperf -n load.yaml` with this configuration.

```yaml
settings:
  artifactsDir: out
  aggregator: functional-consolidator
  env:
    BZA_SESSION_ID: "$BZA_SESSION_ID"
    BZA_SESSION_TOKEN: "$BZA_SESSION_TOKEN"
modules:
  blazemeter:
    generateFailedTransactions: true
execution:
  - executor: pytest
    scenario:
      script: tests
reporting:
  - module: blazemeter
    sessionId: "${BZA_SESSION_ID}"
    signature: "${BZA_SESSION_TOKEN}"
    sendData: false
```

This example uses the session identity locally. It makes no provider request, sends no metrics and leaves session termination to the owner. Never commit a signature. The same file can accompany the engine health reporter or a final external metrics submission. For a new external reporting session, generation waits for the provider to return a session ID. MiniPerf writes the file before submitting the metrics. Uploading the artifact archive is unsupported.

Read `reportInfo` for the session ID, optional test ID, creation time in epoch seconds and report type `FAILED_TRANSACTIONS`. Check `transactions` for the failures. A passing run produces an empty list.

- Functional mode records each failed or broken case with its start time and duration in seconds when available. A case-sensitive `AssertionError` in the message or trace produces an assertion named `assert::<case>`. A missing case name falls back to the suite. General browser errors have a null response code. The report omits traces and response bodies.
- Load mode groups failures by transaction label and leaves timing fields null. Look in `errors`, `assertions` and `failedEmbeddedResources`. JMeter XML supplies up to 1,024 failed direct HTTP children per failed HTTP sample. The reader keeps the first 8,192 characters of each nested URL field. These entries do not add transaction samples. URLs are redacted. A CSV without nested results cannot recover them.

If the optional file cannot be written, the reporter warns and retains the original run verdict. Functional and resource details have a 64 MiB collection budget. Review the run log before treating a missing file as evidence of success.

## Engine health for an existing BlazeMeter session

Select the BlazeMeter reporter and supply an existing session ID, its signature and the Happysocks address. Use `send-data: false` for telemetry-only reporting. The signature authenticates the websocket. The session owner remains responsible for KPI submission and termination.

```yaml
settings:
  env:
    BZA_SESSION_ID: "$BZA_SESSION_ID"
    BZA_SESSION_TOKEN: "$BZA_SESSION_TOKEN"
modules:
  blazemeter:
    happysocks-address: https://metrics.example.test/hs
    engine-metrics-send-interval: 5s
    send-concurrency-metric: true
services:
  - module: monitoring
    local:
      - metrics: [mem, disk-space, bytes-recv]
reporting:
  - module: blazemeter
    session-id: "${BZA_SESSION_ID}"
    signature: "${BZA_SESSION_TOKEN}"
    send-data: false
```

Monitoring values share a health record when their source and millisecond timestamp match. Supported names include `cpu`, `mem`, `disk-space`, `engine-loop`, `conn-all`, `bytes-recv` and names beginning with `net` (case insensitive). More recent samples can overwrite the same metric within a record. The pending health buffer retains the latest 500 raw readings by default. Set `monitoring-buffer-limit` to change this limit and the maximum number of concurrency points per batch.

The reporter sends health during execution and drains the last readings at completion. With `send-concurrency-metric: true`, the finalized combined transaction result supplies one concurrency point per measured second, including measured zero. Seconds with unavailable concurrency are omitted. Each batch requires the peer’s acknowledgement. The transport uses Socket.IO over websocket at `<address path>/api-ws` and namespace `/v1/engine`. Setting `happysocks-use-clickhouse: true` selects `/v1/engine-ch`. A local Socket.IO server verified the transport. Production peer qualification remains open.

## Discover cloud locations and saved tests

Run `miniperf -locations run.yml` to print the IDs and names of eligible public and private BlazeMeter locations and exit. The CLI reads enabled workspaces across the accounts visible to the configured token. The listing also works with `-n`. The selection finishes before local workloads, services, plugins and reporters start.

To check how a saved test resolves, select `provisioning: cloud` and enable `modules.cloud.prepare-only`. The following configuration resolves a named test.

```yaml
provisioning: cloud
modules:
  cloud:
    prepareOnly: true
    account: Example account
    workspace: Performance
    project: Storefront
    test: Checkout
```

Supply the provider token through your configuration. Shared `modules.blazemeter` options apply to discovery, with `modules.cloud` taking precedence. Account, workspace and project accept numeric IDs or names. The test can also be a digit string or a full BlazeMeter test link. Omitted scope resolves through the account’s default project. Leaving `test` unset selects the provider’s default saved test by name. Missing or ambiguous resources fail the preflight. The result prints the resolved IDs and eligible default location.

For a copied test link, set `test` to the full quoted URL and omit the three name selectors. For example, `test: "https://a.blazemeter.com/app/#/accounts/1/workspaces/3/projects/6/tests/7/history/details?view=recent"` selects test 7 under project 6. Preflight and workload upload use the four numeric IDs and ignore the browser tab, query and fragment. The link never changes the configured API destination. A malformed route under that app prefix, an unsafe integer or a conflicting scope stops the operation before discovery. Check the resolved IDs with `prepareOnly: true` before authorizing an upload to an existing test.

The built-in default is `us-central1-a`. Override it with `modules.cloud.default-location`. If it is unavailable in the selected workspace, the CLI chooses the first sorted sandbox usable for load testing, then the first sorted location. This value describes the selection rule for a prospective workload. The saved test keeps its own location plan. The preflight uses read-only requests.

## Upload a cloud performance workload

Select `provisioning: cloud`, supply a provider token, and run `miniperf run.yml` from the project. This example creates or updates the named performance test in the selected project, then starts it. An explicit test ID selects an existing performance test in that project.

```yaml
provisioning: cloud
modules:
  cloud:
    project: Storefront
    test: Checkout
    token: ${BZA_TOKEN}
scenarios:
  checkout:
    script: assets/checkout.js
execution:
  - executor: k6
    scenario: checkout
    files: [assets/orders.csv]
    concurrency: 2
    iterations: 4
```

The provider receives the workload under its required YAML filename and the files as `checkout.js` and `orders.csv`. The client rewrites exact path values in the YAML. Script bytes are preserved, so this script should open `orders.csv` by its uploaded basename. List script dependencies in `execution[].files`. Each execution can set a `locations` map of provider IDs and weights. An execution without locations uses the top-level map, then the selected workspace’s default. For scoped concurrency or throughput, the uploader selects the cloud value.

Resource discovery covers authored k6 scripts, native JMeter plans and generated HTTP JMeter scenarios, including CSV data sources, request body files, upload files, JSR223 script files and included scenarios. Supply regular files under the entrypoint directory with distinct basenames. File limits are 64 MiB each, 128 MiB total and 10,000 files. Directory packaging and functional cloud uploads are outside this upload mode.

For a native JMeter scenario, set `scenarios.<name>.script` to a UTF-8 `.jmx` file. The uploader selects literal `File.path`, `filename` and `BeanShellSampler.filename` inputs in active elements and follows literal Include Controller paths into JMX fragments. It first looks under the project directory, then beside the owning JMX file. The upload contains the selected plans and dependencies under distinct basenames. Only the uploaded copies have their file properties rewritten. Listener output paths and disabled elements are skipped. Variable and function expressions stay in the plan for JMeter to resolve at runtime. List any files they require in `execution[].files` and use the uploaded basenames in those expressions. Missing files, conflicting basenames, paths outside the project and recursive includes stop preparation before a provider write.

By default, updating a saved test deletes its previous files before uploading the workload. Set `modules.cloud.delete-test-files: false` to keep additional files. The client posts up to 50 resources per multipart request. It starts the master after all uploads, property updates and provider validation succeed. Provider validation also handles the uploaded pass/fail configuration. A failed preparation can leave a newly created or partially updated test. If the provider accepted a start but its response was lost, check the project’s masters before starting a new CLI invocation.

The upload, status and final report paths have been exercised against a disposable local provider. Hosted account and engine execution qualification remain open.

For a JMeter CSV replay, the external reporter reads the measured `allThreads` value as an absolute concurrency gauge. Labels and thread groups in the same source share the most recent reading in each second. Distinct named hosts in a CSV and independently configured inputs contribute separate gauges. A missing reading, or an empty host in a CSV that explicitly declares `Hostname`, leaves the interval’s gauge unavailable. The reporter requires measured interval metrics and known sample verdicts before it starts a session. A recorded failure contributes to failed counts even when the JTL does not identify its failure subclass.
