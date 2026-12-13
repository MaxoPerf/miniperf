# Services, reporters, aggregators and provisioning

Use this reference for workload files with an `execution` list. A service prepares or monitors the run. An aggregator combines samples. A reporter displays results, writes a file or sends data to another system. Provisioning selects where the workload runs. Native journey files use a separate `version: 1` grammar with steps, tools and hooks.

## Select modules and understand defaults

| YAML location | Selection | Bundled default |
| --- | --- | --- |
| `services` | List of names or mappings with `module` and per-run options | `monitoring` with local metrics |
| `reporting` | List of names or mappings with `module` and report options | `final-stats`, `console` |
| `settings.aggregator` | One module name | `consolidator` |
| `provisioning` | One provider name | `local` |
| `modules` | Settings keyed by the configured module name | Built-in class mappings and module defaults below |

Lists normally append to inherited lists. Prefix a key with `~` to replace it. The CLI flag `-n` skips system defaults, so declare everything you need when using it. Use duration suffixes such as `100ms`, `1s` and `2m`. Numeric durations count seconds. The session check interval defaults to `100ms` and is configurable through `settings.checkInterval`.

For a local example, save this as `reports.yaml`. The commands below create one JMeter CSV sample. The `external-results-loader` executor replays it without contacting a server.

```yaml
settings:
  artifactsDir: results
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 95, 99]  # Percentile ranks, not durations.
  console:
    disable: true
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
    scenario: {}
reporting:
  - module: final-stats
    dump-csv: summary.csv
  - module: passfail
    criteria: ["fail>0, continue as failed"]
  - module: junit-xml
    data-source: pass-fail  # One case per criterion.
    filename: checks.xml
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf -n reports.yaml
```

Expect a passing run, `summary.csv` and `checks.xml`. Change the final CSV field to `false` and rerun MiniPerf. The criterion fails and the CLI exits with code 3.

## Service settings

Use a service entry for options marked **Entry**. Put **Module** options under `modules.<name>`. Unless listed as a bundled default, each service needs explicit selection.

| Service | Purpose and configuration | Defaults and limits |
| --- | --- | --- |
| `shellexec` | Run trusted shell commands at `prepare`, `startup`, `check`, `shutdown` or `post-process`. **Entry** accepts a command string, a mapping with `command`, or a list per stage. Task options are `cwd`, `env`, `out`, `err`, `background` and `ignore-failure`. **Module** supplies `default-cwd` and `env`. | Explicit local configuration required. Foreground execution and failure propagation by default. Working directory defaults to the project. Set `cwd: artifacts-dir` to work in the artifacts directory. Background output goes to separate files by default. A check command can run repeatedly. |
| `unpacker` | Extract ZIP archives during preparation. **Entry** lists `files`, including local paths and HTTP(S) URLs. Exact matching configuration values become archive basenames without the ZIP extension. | Local by default. Downloads time out after 30s. Per invocation, at most 256 archives, 100,000 entries, 2 GiB input and 2 GiB expanded. Rejects unsafe paths, symlinks, duplicate files and file collisions. |
| `pip-install` | Prepare Python dependencies. **Entry** lists `packages` as requirements, wheel paths or name/version mappings. Entry `temp` overrides module `temp`. | Explicit local config. Uses `python3` on POSIX and `python` on Windows. Temporary by default, with versioned packages under artifacts. Set `temp: false` for reuse under the home directory. Missing pip or inventory failure stops preparation. A failed pip install warns and continues. Use pip's own offline settings. |
| `install-checker` | Verify tools before a run. **Module** accepts `include` and `exclude` as lists or comma-separated names, plus `offline`. Configure each tool in its own module. | Checks all registered installers by default. Exclusions win. Built-ins are `k6`, `jmeter`, `java`, `mocha`, `newman`, `pytest`, `robot`, `locust` and `molotov`. Downloads may occur unless disabled. Unknown selections, an empty selection or failed checks fail preparation. **Success exits without starting the workload.** |
| `virtual-display` | Start Xvfb and set `DISPLAY` for child processes. **Entry** accepts `width` and `height`. **Module** sets executable `path`. | `Xvfb`, 1024 × 768, depth 24, automatic display number, no TCP listener. One owner per process. Windows warns and continues without a display. |
| `android-emulator` | Launch an existing Android virtual device. **Module** requires `avd` and accepts `path` and `timeout`. Probes available AVDs and waits for ADB boot completion. | Defaults to `$ANDROID_HOME/tools/emulator` and 30s. Uses SDK platform tools or ADB on PATH. Exports the selected serial, restores the environment and stops its child on cleanup. A real AVD boot remains unverified. |
| `appium` | Start a local Appium 1.x listener. **Module** sets `path`, `addr`, `port` and `timeout`. | Defaults to `appium`, loopback `127.0.0.1` only, port 4723 and 30s, maximum 120s. Requires `/wd/hub/status`. Install the server, driver and device separately. Appium 2 and 3 are unverified. |
| `jmx-rampup` | Apply authenticated local controller targets to JMeter processes. **Module** sets `enabled`, `rampup_addr`, `rampup_port` and `rampup_pass`. | Disabled by default. Loopback only, localhost port 6000. Replace the built-in shared key before use. Polls every 500ms. The thread group must consume `BM_CTG_TargetLevel`. Fixed thread counts stay fixed. Peer errors stop polling and appear in `rampup.err`. |
| `proxy2jmx` | Record traffic through a BlazeMeter account proxy. **Module** requires `token` and accepts `address`, falling back to `modules.blazemeter`. **Entry** overrides module `simpleOutput` and `smartOutput`. | Local Linux or Windows. Uses the account-wide recorder, so coordinate runs. Workload clients must honor proxy settings. Protected proxies are unsupported. Success or Ctrl+C downloads separate simple and smart JMX files using a `generated` stem with a scenario suffix when available. Other failures skip conversion. |
| `monitoring` | Collect system or remote metrics. Configure source lists on the entry. | See the source table below. |
| `passfail` | Evaluate criteria against the same results used for reports. | Also selectable under `reporting`. See the criteria section. |

## Monitoring sources

Each source needs a nonempty `metrics` list. Set `logging: true` on a source to retain CSV measurements in the artifacts directory. CSV logging defaults to off. Local entries combine into one client, with later fields taking precedence. Remote entries use separate clients.

| Entry key | Inputs and defaults | Data and failure behavior |
| --- | --- | --- |
| `local` | `label: local`, `interval: 1s`. Bundled metrics are `cpu`, `mem`, `disk-space` and `engine-loop`. Linux also enables `bytes-sent`, `bytes-recv`, `disk-read`, `disk-write` and `conn-all`. | CPU, memory and disk usage are percentages. Engine loop usage is a ratio. Linux adds byte rates and connection counts. Unsupported metrics or unavailable counters fail the run. |
| `graphite` | HTTP(S) `address` and target expressions. Defaults to a label from the address, `interval: 5s`, `timeout: 5s`, `until: 0s`. The default `from` lookback is 1,000 times the interval, or 5,000s. | Queries `/render` for the last non-null value per series. Responses are limited to 8 MiB. Failed polls clear cached readings, warn and retry at the next interval. |
| `server-agent` | PerfMon TCP `address` with optional port, default 4444. Label defaults to host and port. Interval defaults to 1s, truncated to whole seconds. Connection and handshake timeout defaults to 10s. | Requires a running compatible peer. Uses the peer's numeric scale. A bad frame or disconnect fails the run. |

## Aggregation and pass criteria

| Aggregator | Behavior | Settings and limits |
| --- | --- | --- |
| `consolidator` | Groups performance observations by time, scenario, label, sample kind and outcome. | **Module** `percentiles` defaults to `[0, 50, 90, 95, 99, 99.9, 100]`. Values must be numbers from 0 to 100. Duplicate ranks collapse. Missing distributions cannot supply percentiles. |
| `functional-consolidator` | Selects functional case handling for compatible adapters and reports. The `-func` alias also disables the console. | Counts passed, failed, broken and skipped cases. A completed suite with failed cases may still exit successfully. Configure explicit criteria for a failing CI verdict. Unsupported performance-only adapters do not gain case reporting. |

For the performance consolidator, `ignore-labels` defaults to the prefix list `[ignore]`. Use a list even for one prefix. `generalize-labels` defaults to 500 and groups similar transaction labels per reader. Set it to 0 to turn off folding. Set `settings.rampUpExclude: true` to exclude the longest configured ramp-up. JTL buffering uses `min-buffer-len` of 2s, unbounded `max-buffer-len`, `buffer-multiplier` of 2 and `buffer-scale-choice` of 0.5, which selects the middle position among the sorted percentile ranks.

Put a `criteria` list on a `passfail` service or reporter for global rules. Execution and scenario lists scope rules to that execution. There are no rules by default.

| Criterion field | Values and defaults |
| --- | --- |
| `subject`, `condition`, `threshold` | Required for mappings. Subjects include `avg-rt`, `avg-lt`, `avg-ct`, `stdev-rt`, `p95`, `concurrency`, `hits`, `bytes`, `succ`, `fail` and response codes such as `rc500`. Use equality or ordered comparisons. Percentages apply to successes, failures and response codes. |
| `tier`, `label` | Defaults to all transaction labels. Select `request` or `step` for those populations. |
| `timeframe`, `logic` | Defaults to a final check. Timed windows use whole seconds with `for` by default, or `within` or `over`. |
| `stop`, `fail`, `message` | Both booleans default to true. Set `stop: false` to continue collecting results. A failed criterion produces exit code 3. Custom criterion classes are unsupported. |

## Reporters

| Reporter | Configuration and output | Defaults and limits |
| --- | --- | --- |
| `console` | Local live view. **Module** sets `disable`, `mode` and `filter`. Choose `mode: plain` for text. | Enabled unless quiet, explicitly disabled or excluded by placement. Filter defaults to `all`. Also accepts `passed`, `failed_error_code` and `failed_assertion`. Filtering changes the view without changing the saved verdict. |
| `final-stats` or `final_stats` | Final performance or case summary. **Entry** switches `summary`, `percentiles`, `summary-labels`, `test-duration` and `failed-labels`. Set `dump-csv` or `dump-xml` to project-relative paths for performance exports. | First four switches default on, failed labels off. No export files by default. In functional mode `report-tests` defaults to `failed`. Use `all` and optionally `print-stacktrace: false` for concise case output. Attached cloud reports use provider summaries and CSV tables. Detached runs have no final report. |
| `junit-xml` | **Entry** sets `filename` and `data-source`. Default `sample-labels` writes one case per transaction label. `pass-fail` writes one per criterion, including errors for unavailable criterion data. | Defaults to `xunit.xml` in artifacts with a numeric suffix on collision. A supplied path resolves from the project and may overwrite an existing file. Functional case events take priority over either source. No label report is written without samples. |
| `passfail` | Evaluates the reporter entry's `criteria`. | Uses the same evaluator as the service. Declare each rule once. |
| `influxdb-reporter` | Sends transaction metrics to InfluxDB 1.x. **Module** requires `database` and `measurement`. Set `host`, `port`, `https`, `username`, `password` and optional `application`. Entry `application` overrides the module. | Defaults to HTTP localhost port 8086. Enable HTTPS for remote systems. Entry `sendData` and `percentiles` default true. Disabling sending skips the ping and writes. Otherwise the reporter pings before execution, drains closed seconds periodically and flushes on completion. Requests time out after 30s. Connection and write failures fail the run. |
| `blazemeter` | Submit final results or send existing-session telemetry. The `-report` alias selects it. | Opt-in external transfer. See the modes below. A cloud workload upload skips the separate local uploader. |

### BlazeMeter reporting modes

| Mode | Required configuration | Scope |
| --- | --- | --- |
| Final performance submission | Select the reporter. With a module `token`, supply entry `testId`. Without a token the provider can create an anonymous external session. | Sends measured intervals at completion. Requires known verdicts, timing, latency, bytes, concurrency and interval response codes. Incomplete distributions omit histogram or percentile fields. |
| Engine health for an existing session | Entry `sessionId`, `signature`, `sendData: false`. Module `happysocksAddress`. Optional entry `masterId`, `calibrationId`, `calibrationStepId`. | Socket.IO over websocket. The session owner submits KPIs and terminates the session. Module `sendConcurrencyMetric` defaults off. When enabled it omits seconds with unknown concurrency. TLS verification is mandatory. |
| Local failed-transaction file | Module `generateFailedTransactions: true`, default false. For file-only output, supply entry `sessionId`, `signature`, `sendData: false` and omit the telemetry address. | Writes `failed_transactions.json` in artifacts. Can accompany either reporting mode. Functional and resource details have a 64 MiB collection budget. File errors warn without changing the verdict. |

Health settings under `modules.blazemeter` include `monitoring-buffer-limit` (500, range 1–100,000), `engine-metrics-send-interval` (5s), `happysocks-connect-timeout` (7s), `happysocks-request-timeout` (10s) and `happysocks-use-clickhouse` (false). Setting `sendData: false` by itself cannot establish either existing-session mode.

## Provisioning

| Provider | Selection and configuration | Defaults and limits |
| --- | --- | --- |
| `local` | Run executors on this machine. `modules.local.capacity` caps concurrent execution entries. `sequential: true` or `-sequential` sets the cap to one. | Default provider. Omitted or zero capacity leaves the scheduler uncapped. Other capacities must be positive integers. This limits execution entries independently of each executor's virtual users. The bundled default executor is `jmeter`. |
| `cloud` | BlazeMeter provider. Set `modules.cloud.token`. Provider settings override shared `modules.blazemeter` values. | Attached by default. Discovery, saved-test launch and performance upload have different effects, detailed below. |
| `maxoperf` | Interactive workload binding and launch through MaxoPerf. Requires a local entrypoint, project and workspace scope, credentials and explicit review. | Separate approvals for creation when needed, file changes and starting load. Noninteractive input cannot approve writes. Use the native journey cloud commands for frozen journey revisions. |

### Cloud provider operations

Shared endpoint defaults are `address` at `https://a.blazemeter.com`, `dataAddress` at `https://data.blazemeter.com` and `timeout` of 30s. Use HTTPS or loopback HTTP. Keep tokens and signatures out of source control.

| Operation | Configuration and side effects |
| --- | --- |
| List locations | `-locations` or `dumpLocations: true` reads available locations and exits before local workloads and services start. |
| Resolve a saved test | `prepareOnly: true` performs read-only discovery. Select `account`, `workspace`, `project` and `test` by name or ID, or use a full test link without conflicting selectors. Ambiguous selections fail. |
| Launch an existing test | With no local executions, specify `testId`. The provider looks up the test and starts one run. `detach: true` or `-detach` leaves it running without final reports. Attached runs poll status and check session errors and provider thresholds. Check remote state before retrying an uncertain start. |
| Create or update and launch | With local executions, provide a supported k6 script or JMeter performance workload. Select the destination test and review files first. **By default, updating a saved test deletes its previous files.** Set `deleteTestFiles: false` to preserve other files. Upload and validation precede launch. A failed operation can leave partial changes. |
| Placement | Execution `locations` override top-level weights. The bundled `defaultLocation` is `us-central1-a`, with fallback to an eligible sandbox and then an available location. Saved tests keep their own placement. `dedicatedIps` and `sendReportEmail` default false. `cloudMode` selects the provider execution type. |

Upload regular files inside the project with unique basenames. List script dependencies in `execution[].files`. Limits are 64 MiB per file, 128 MiB total and 10,000 files, in batches of up to 50. Directories, functional uploads and combining `launchExistingTest: true` with local executions are unsupported. Provider simulations verify the upload path. Live hosted execution remains unqualified.

### MaxoPerf provider settings

Configure these keys under `modules.maxoperf`. They use the workload provider's existing spelling.

| Setting | Required values and behavior |
| --- | --- |
| Connection | `api-origin` or `MAXOPERF_API_URL`, plus `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID` in the environment. Optional `MAXOPERF_CONSOLE_URL` supplies the run link. |
| Existing test | Supply `project-id`, `workspace-id` and `test-id`. Review placement, load and the file comparison. Changed inputs invalidate the review. |
| New test | Supply `project-id`, `workspace-id`, `name`, `engine-kind`, a `load-profile` mapping and either a `location-plan` mapping or `private-datacenter-id`. Creation needs a separate confirmation. |
| Files | `assets` is an optional list of project-relative files. Automatic discovery follows supported includes, scenario scripts and data sources. Use distinct flat names. Dynamic or unverifiable references fail review. |

## Placement, aliases and extensions

Use `runAt` on a service or reporter entry to select the authored provisioning name. A mismatch skips the entry. This filters modules on the client and does not install a service on remote workers. For `appium` and `virtual-display`, omit `runAt` on active entries because their strict option checks reject it. Use a separate local configuration layer for those services.

Repeated entries merge once per configured alias for services `install-checker`, `monitoring`, `virtual-display`, `jmx-rampup` and `proxy2jmx`, and reporters `console`, `influxdb-reporter` and `blazemeter`. The first position is retained. Lists append, mappings merge and later scalar values win before placement filtering. Other entries keep independent instances.

Use the spellings shown in the tables. Options with a registered alternative such as `runAt` and `run-at` accept either form. Supplying both in one mapping fails. Keep literal module names, plugin keys and metric names unchanged.

Installed extensions require `settings.plugins` and namespaced contribution IDs. Select additional sample consumers through `settings.sampleListeners`. Each listener must implement `onSample`. Duplicate listeners and recursive sample emission are rejected. Only load packages you trust.

## Compatibility-only and unsupported behavior

| Name or feature | What happens |
| --- | --- |
| `screenshoter`, `capturehar` | Local compatibility stubs warn and produce no screenshots or HAR. Nonlocal selection fails. |
| `maxoperf_aggregate_ldjson` | Accepted reporter marker. The runner owns KPI and error LDJSON output. The marker creates no additional writer and configures no upload. |
| Legacy `class` strings | Recognized class names map to built-in implementations. Unknown legacy classes fail resolution. Arbitrary Python modules cannot be loaded by supplying a class name. |
| External reporter archive upload, public reports and monitoring upload | `uploadArtifacts`, `publicReport` and `sendMonitoring` are unsupported in the external reporter. Existing-session health uses its separate transport. |
| Unknown modules and monitoring sources | Unregistered contributions and unsupported monitoring source names fail. A matching name in a configuration file alone does not provide an implementation. |
