# Remote bridge executors

Select a Linux worker with `modules.<executor>.bridgeUrl`, an execution’s `bridgeUrl`, global `settings.bridgeUrl`, or `BRIDGE_URL`, in that order. A module’s optional `bridgeToken` supplies its bearer token. The bridge must use HTTPS outside loopback and provide `/info`, `/command`, `/upload` and offset-based `/file` reads. Its advertised OS and root directory must identify a Linux worker. An explicit `modules.<executor>.remoteOs` or `REMOTE_OS` must select Linux.

If the runner reports `requires explicit bridge-url`, configure one of those URL sources. If discovery returns an error, inspect the selected endpoint and its `/info` response first. MiniPerf stops before staging files or executing commands. A lower-priority URL will not take over a failed connection. Setting `remoteOs: linux` still requires the worker to return `os: linux` and an absolute Linux `rootPath`.

| Executor | Native inputs on the worker | Result delivery |
| --- | --- | --- |
| `remote-jmeter` | Prepared JMX with JMeter installed | Reads flushed JTL bytes as the test runs. Complete CSV rows or XML samples enter the replay reader immediately. |
| `remote-pytest` | Native Python file or test directory, Python and pytest | Publishes completed native JUnit cases during execution and reconciles the final XML. Use `scenario.additionalArgs` with `-k`, `-m` or both. |
| `remote-selenium` | Native Selenium file or directory with explicit `scenario.runner: pytest`, plus pytest, browser and driver | Uses the same completed-case stream as remote pytest. The upstream remote Apiritif and delegate modes remain outside this implementation. |
| `remote-playwright` | Native test file or project directory, Node and installed Playwright | Publishes completed cases and user steps from the worker’s test reporter. Projects with retries use final JSON so superseded attempts stay out of the totals. A project directory runs with its own Playwright configuration. A single test file also discovers adjacent `playwright.config.ts` or `.js`. |
| `remote-junit` | Compiled test JAR or class directory, a relative `scenario.console-jar` and Java | Consumes the Jupiter XML once its native suite closes. The console writes this report at suite completion, so individual unfinished-suite cases do not appear live. |

The bridge does not carry failed request and response bodies. With `captureErrorBodies` enabled, each remote executor reports that they are unavailable and records none. Request observations and failure counts remain.

```yaml
execution:
  - executor: remote-pytest
    concurrency: 2
    scenario: checkout
    files:
      - shared-fixtures
scenarios:
  checkout:
    script: tests
    additionalArgs: '-k "checkout and small"'
settings:
  bridgeUrl: http://127.0.0.1:8000
```

Install pytest-xdist on the Linux worker for parallel runs. [Worker counts and selectors](executors.md#run-pytest-with-multiple-workers) follow the same rules as local pytest. Fixed counts use the controller’s CPU ceiling. With `concurrency: auto`, xdist chooses on the remote host. The remote plugin tracks the peak number of tests in progress for each case from setup through teardown. Two overlapping tests can each report two, even though together they used just two workers. Older XML-only journals leave concurrency unavailable.

The module settings also accept `bridge-url`, `bridge-token` and `remote-os`. Keep tokens out of checked-in files. Use one spelling per setting in each mapping.

For remote Playwright, use `browser` to select a configured Playwright project and `test` for the native `--grep` title pattern. For example, to run only the checkout test in the desktop project, use this configuration with your bridge URL.

```yaml
execution:
  - executor: remote-playwright
    scenario: checkout
    holdFor: 30s            # Repeat the selection until the worker reaches 30 seconds.
scenarios:
  checkout:
    script: suite/cart.spec.js
    files: [suite/helper.js] # The spec imports ./helper.
    browser: desktop        # A project in suite/playwright.config.js
    test: 'checkout$'
settings:
  bridgeUrl: http://127.0.0.1:8000
```

A Playwright spec inside the project retains its relative path. MiniPerf runs it from its directory, stages adjacent `playwright.config.ts` and `playwright.config.js` files if present, and selects the literal spec path. Declare other imports under `files`. Omit either filter to keep all matching projects or titles. The remote runner sets workers to `concurrency`, which defaults to one. Choose a stopping rule in `execution`.

| Settings | When Playwright stops |
| --- | --- |
| `iterations: 3` | Each selected test repeats `concurrency × 3` times. With neither `holdFor` nor `iterations`, each test repeats `concurrency` times. |
| `holdFor: 30s` | The worker repeats the suite until 30 seconds have elapsed. Each invocation repeats every selected test `concurrency` times. Project setup and teardown run again on each invocation. |
| Both | The worker stops at the deadline or after the requested repeats, whichever comes first. |

Timed runs require an installed `@playwright/test` package resolvable from the worker suite directory. Use `holdFor` or `hold-for` once. The limit accepts positive durations from 1 to 2,147,483,647 whole milliseconds. Numeric values mean seconds. Ramp-up, throughput and live resizing are unsupported.

The clock starts on the worker before Playwright launches. It includes test discovery and browser startup. At the deadline the worker asks Playwright to interrupt and allows up to five seconds to finish writing results. Report transfer can add more time. MiniPerf reconciles the journal with the completed attempts from all native JSON reports in `report.json`. An interrupted attempt contributes no verdict. Completed assertion failures remain available to pass/fail criteria. If no test finishes, the command fails. Increase `holdFor` or check the filters and worker setup.

Other scripts upload under their basename in a unique worker directory. Execution `files` and `scenario.files` accept project-relative files or directories and retain their relative paths. Directory inputs include their contents. Symlinks, special files, escapes and collisions with runner outputs fail preparation. The limits are 16 MiB per file, 64 MiB total, 4,096 entries and 32 directory levels.

On a lost file response the reader requests the last accepted byte offset again. A poll reads up to 32 ranges with a 1 MiB page and stops after approximately 1 MiB. A zero-length range is the current end of the append-only report. Earlier KPI seconds become eligible for publication when a later native timestamp passes the writer’s lateness allowance. A long pause alone leaves the current second open. The runner retries transient failures of range reads and process-status queries. A process launch is issued once. Stream offsets and completed-case accounting belong to the current CLI process; resuming from a CLI restart or a replaced worker file requires a bridge identity and checkpoint protocol. Each result file is limited to 16 MiB. After the worker exits, the runner allows up to 30 seconds to drain final data and verify the exit status.

Cancellation verifies the PID still refers to this run’s wrapper, signals it, and waits for exit. The Linux wrapper uses `setsid` to stop the owned process group. On interruption the reader makes one final bounded poll for complete records with a two-second deadline. Timed Playwright uses the same two-second read budget to recover completed results from the final report, including suites with retries. If that read fails, a diagnostic identifies the missing report. Already published rows retain their native verdicts. Raw JMeter failures may lack the evidence needed to distinguish a response-code failure from an assertion failure.

Errors name the failing bridge operation and the bridge scheme and host (never credentials, query or token), for example `Bridge /command at https://worker:8443 failed: timed out`. A worker that exits without writing its report fails with `exited N without a result report` followed by the tail of the worker's own output, which the wrapper records in `worker.log` in the run directory.

When a run fails because the bridge is unreachable (authentication failure, a partition longer than the retry budget, a bridge restart), the runner makes a best-effort stop of the remote process and removes the run directory, each bounded to a few seconds so the CLI never hangs. If the bridge cannot be reached, the worker cleans up by itself. The CLI refreshes a lease file in the run directory while the run is in progress. When the worker has not heard from it for `modules.<executor>.orphan-timeout` (default 120 seconds, at least one second), the worker stops the native process group and removes `<rootPath>/miniperf-<uuid>`. The CLI warning names the bridge host, the remote PID and that directory. Set a longer `orphan-timeout` if your network routinely pauses for longer. The worker needs `stat` and `date` with epoch support, which GNU coreutils and BusyBox provide.

A launch request that the bridge executes twice starts the native tool once, and either process ID follows and stops that run. A bridge that can receive an upload twice must replace the file atomically, because the worker may already be reading it.

The loopback qualification runs native tools against a disposable bridge. Real external bridge interoperability, Windows workers, remote load controls, generated remote scripts and tool installation remain open. From a built checkout, run `node --test test/remote.test.mjs test/remote-live.test.mjs test/remote-streaming.test.mjs`. Supply `MINIPERF_REAL_BRIDGE_PYTHON`, `MINIPERF_JMETER_PATH`, `MINIPERF_TEST_PLAYWRIGHT`, `MINIPERF_TEST_JAVA`, `MINIPERF_TEST_JUNIT_JAR`, and `MINIPERF_TEST_ECJ_JAR` for native checks and the optional Chrome/ChromeDriver binary paths for the Selenium case.
