# Remote bridge executors

Select a Linux worker with `modules.<executor>.bridge-url`, an execution’s `bridge-url`, global `settings.bridge-url`, or `BRIDGE_URL`, in that order. A module’s optional `bridge-token` supplies its bearer token. The bridge must use HTTPS outside loopback and provide `/info`, `/command`, `/upload` and offset-based `/file` reads. Its advertised OS and root directory must identify a Linux worker. An explicit `modules.<executor>.remote-os` or `REMOTE_OS` must select Linux.

| Executor | Native inputs on the worker | Result delivery |
| --- | --- | --- |
| `remote-jmeter` | Prepared JMX with JMeter installed | Reads flushed JTL bytes as the test runs. Complete CSV rows or XML samples enter the replay reader immediately. |
| `remote-pytest` | Native Python file or test directory, Python and pytest | Publishes completed native JUnit cases during execution and reconciles the final XML. `scenario.additional-args` can select one pytest `-k` keyword expression or `-m` marker expression. |
| `remote-selenium` | Native Selenium file or directory with explicit `scenario.runner: pytest`, plus pytest, browser and driver | Uses the same completed-case stream as remote pytest. The upstream remote Apiritif and delegate modes remain outside this implementation. |
| `remote-playwright` | Native test file or project directory, Node and installed Playwright | Publishes completed cases and user steps from the worker’s test reporter. Projects with retries use final JSON so superseded attempts stay out of the totals. A project directory runs with its own Playwright configuration. A single test file also discovers adjacent `playwright.config.ts` or `.js`. |
| `remote-junit` | Compiled test JAR or class directory, a relative `scenario.console-jar` and Java | Consumes the Jupiter XML once its native suite closes. The console writes this report at suite completion, so individual unfinished-suite cases do not appear live. |

```yaml
execution:
  - executor: remote-pytest
    scenario: checkout
    files:
      - shared-fixtures
scenarios:
  checkout:
    script: tests
    additional-args: '-k "checkout and small"'
settings:
  bridge-url: http://127.0.0.1:8000
```

The runner uploads the named script under its basename in a unique worker directory. Execution `files` and `scenario.files` accept project-relative files or directories and retain their relative paths. Directory inputs include their contents. Symlinks, special files, escapes and collisions with runner outputs fail preparation. The limits are 16 MiB per file, 64 MiB total, 4,096 entries and 32 directory levels.

On a lost file response the reader requests the last accepted byte offset again. A poll reads up to 32 ranges with a 1 MiB page and stops after approximately 1 MiB. A zero-length range is the current end of the append-only report. Earlier KPI seconds become eligible for publication when a later native timestamp passes the writer’s lateness allowance. A long pause alone leaves the current second open. The runner retries transient failures of range reads and process-status queries. A process launch is issued once. Stream offsets and completed-case accounting belong to the current CLI process; resuming from a CLI restart or a replaced worker file requires a bridge identity and checkpoint protocol. Each result file is limited to 16 MiB. After the worker exits, the runner allows up to 30 seconds to drain final data and verify the exit status.

Cancellation verifies the PID still refers to this run’s wrapper, signals it, and waits for exit. The Linux wrapper uses `setsid` to stop the owned process group. On interruption the reader makes one final bounded poll for complete records with a two-second deadline. Already published rows retain their native verdicts. Raw JMeter failures may lack the evidence needed to distinguish a response-code failure from an assertion failure.

The loopback qualification runs native tools against a disposable bridge. Real external bridge interoperability, Windows workers, remote load controls, generated remote scripts and tool installation remain open. From a built checkout, run `node --test test/remote.test.mjs test/remote-live.test.mjs test/remote-streaming.test.mjs`. Supply `MINIPERF_REAL_BRIDGE_PYTHON`, `MINIPERF_JMETER_PATH`, `MINIPERF_TEST_PLAYWRIGHT`, `MINIPERF_TEST_JAVA`, `MINIPERF_TEST_JUNIT_JAR`, and `MINIPERF_TEST_ECJ_JAR` for native checks and the optional Chrome/ChromeDriver binary paths for the Selenium case.
