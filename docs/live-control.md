# Live control by engine

Live control is opt-in. The local CLI control channel applies to a supported running workload, and an acknowledgement describes what the native runner actually observed. A request can be rejected or partially applied; a requested target alone does not establish that work has drained.

The MiniPerf workload wrapper accepts `holdFor` / `hold-for`, `rampUp` / `ramp-up`, `liveControl` / `live-control`, `cohortControl` / `cohort-control`, `maxVus` / `max-vus` and `pluginsDir` / `plugins-dir`. Use one spelling per option. Generated k6 workloads can also use `loadSource: yaml` and a scenario-level `defaultAddress`. Keep native scripts, tool-specific settings, headers and request bodies in their original format. Configuration files also accept `includedConfigs`, `cliAliases`, `scenarioId` and `scenarioRef`. Each engine still enforces its own limits.

For a generated JMeter workload, select a positive hold period and an initial concurrency no greater than `max-vus`. The runner downloads the two pinned thread-group JARs on first use, verifies their SHA-256 digests and reuses them from the tool cache. The existing JMeter `mirror`, `proxy`, `cache-dir` and `downloads-disabled` settings apply. For a manually provisioned installation, set `plugins-dir` to an absolute directory containing `casutg-3.1.1.jar` and `cmn-0.6.jar`. The generated plan uses one instrumented concurrency thread group; imported JMX files are not eligible. On Linux the generated plan can grow and gracefully shrink. Each retiring JMeter thread finishes its current scenario iteration, including trailing requests and postprocessors. Other threads retain their variables and can continue immediately. A completed decrease reports the remaining worker IDs and requires both the admission count and the native JMeter thread count to reach the target.

A concurrency target of zero drains every worker. Raising the target afterwards starts fresh sessions. A command deadline limits the wait for acknowledgement; an accepted target can still take effect as blocked requests complete. Query the actor for its latest observed state before issuing the next revision. The capability is concurrency in virtual users. The generated plan rejects a force-stop control or a pause/resume command. The run can still be interrupted through the CLI process.

```yaml
execution:
  - executor: jmeter
    scenario: smoke
    concurrency: 2
    holdFor: 30s
    liveControl:
      maxVus: 8
      plugins-dir: /opt/miniperf/jmeter-plugins
scenarios:
  smoke:
    requests:
      - https://example.test/
```

Generated k6 live control uses the same positive hold period and `max-vus` without `plugins-dir`. It requires Linux child-listener verification. These generated k6 and JMeter modes require a request list and a timed run. `max-vus` defaults to one. Runtime prerequisites and native observations are checked separately from the configuration schema.

Generated k6 workloads can instead opt into `cohort-control` with finite `iterations` and `max-vus` up to 1000. This mode cannot be combined with `live-control` or `hold-for`; it controls case admission, rather than changing a native executor's VU setting. Both modes require initial concurrency no greater than the configured maximum. The `live-control-config` and `cohort-control-config` catalog entries describe these explicit extensions without changing the legacy unversioned configuration grammar. Linux is the currently exercised platform for these controls.

## Authored Locust HTTP sessions

A single-process headless Locust run can change the number of active virtual users while an authored Python Locustfile runs. Set a positive hold period and a maximum of 1–1000 users. The default maximum is one. The initial concurrency must fit within that maximum. The standalone configuration contract is `locust-live-control-config@1.0.0`.

```yaml
execution:
  - executor: locust
    scenario: checkout
    concurrency: 1
    holdFor: 30s
    liveControl: {maxVus: 4}
scenarios:
  checkout: {script: checkout.py}
```

Use one concrete `HttpUser` class with ordinary method tasks and Locust’s native user lifecycle and dispatcher. Set the desired concurrency on the execution. A class with its own `fixed_count` is ineligible. Authored `on_start` and `on_stop` hooks run on each original user. A decrease retires the newest admitted users. Each finishes its active hook or task, including requests made after a wait inside the task. The others keep their user objects and HTTP sessions. Increasing from zero starts fresh users. Draining users still count toward the physical cap. The observer publishes local worker IDs, the native user count, and which workers are draining.

The control deadline bounds acknowledgement. A held request may finish later, after the caller received a timeout. Read the fresh observed count before sending the next revision. The configured end of the run and process shutdown follow Locust’s own stop semantics. Use ordinary execution for multiple user classes, distributed workers, custom runner or task dispatch, nested task sets, and load shapes. Background work that a task detaches from its user is outside the task boundary. Linux qualification uses Locust 2.47.0.

## Isolated Playwright cases

Set `modules.playwright.caseIsolation: true` only for independent tests. Use a single test file and the default Playwright project. Each admitted case runs in a fresh Playwright process with one native worker. The test receives its normal per-case fixtures, browser context and page. Browser sessions, module globals and worker-scoped state do not persist across cases.

```yaml
execution:
  executor: playwright
  scenario: checkout
  concurrency: 1
scenarios:
  checkout:
    script: checkout.spec.ts
modules:
  playwright:
    caseIsolation: true
    command: ./node_modules/.bin/playwright
```

Discovery reads the native test IDs and declaration locations. Before executing a case, the runner verifies that its selection contains exactly the same ID. Cases must have distinct declaration locations. Use whole-suite mode for Playwright configuration files, multiple projects, serial suites, shared before/after-all hooks, custom fixtures, retries or repeats. Test files must also be safe to import repeatedly during discovery and execution.

Grow admits additional cases. Shrink, pause and graceful stop let an admitted case finish with its browser open. Force stop terminates active cases. The emitted case and observation events carry the native `caseId` and the logical cohort `workerId`. A retained worker keeps that ID when it accepts its next independent case. Linux qualification uses Playwright Test 1.50.1 and HTTP operations held open in Chromium.

## Isolated Selenium and Apiritif pytest scripts

Set `modules.selenium.caseIsolation` or `modules.apiritif.caseIsolation` to `true` for an authored Python test file with independent cases. Each framework uses the pytest executable from its `command` setting and the dependencies installed in that Python environment. A Selenium test can open a fresh local browser through a function-scoped fixture. An Apiritif test can use a separate HTTP client for each case.

`caseIsolation` is read only from `modules.<executor>`. The same key on an execution entry has no effect.

```yaml
execution:
  executor: selenium
  scenario: checkout
  concurrency: 1
scenarios:
  checkout:
    script: test_checkout.py
modules:
  selenium:
    command: ./.venv/bin/pytest
    caseIsolation: true
```

Discovery uses pytest’s native node IDs, including parameter IDs. Each admission runs one verified node in a fresh process. Case and observation events carry that node’s `caseId`, the retained logical `workerId` and the original executor. A grow command can admit another pending case. A graceful shrink, pause or stop waits for admitted cases to finish. Force stop signals active pytest processes.

Use whole-suite execution for generated request lists, shared class/module/package/session fixtures, cross-case globals, nested worker pools and retry plugins. Files and collection hooks must be safe to import repeatedly. The runner checks fixture scopes at collection and setup. The isolation setting is the author’s assertion that independent processes preserve the script’s behavior.

Both script modes use their ordinary JUnit verdicts and native assertion diagnostics. Generated Selenium journeys have a separate HTTP evidence path. The Linux qualification used pytest 9.2.0, Selenium 4.37.0 with Chrome and ChromeDriver 153.0.8010.52, and Apiritif 1.1.3. It held browser navigation and HTTP responses open while increasing and draining concurrency, and compared the JUnit labels and verdicts with whole-suite runs.

### Isolated Mocha cases

Set `modules.mocha.caseIsolation: true` for one authored test file whose cases can run independently. Set the execution’s `concurrency` to the initial number of workers. Mocha loads the file for discovery and again in a fresh process for each admitted case. Module initialization must be safe to repeat. A file-relative path and the native suite and test titles identify each case. Pending cases retain their skipped verdict.

Native `beforeEach` and `afterEach` hooks run with the selected case. Its reported interval includes those hooks. Failed assertions in the body or a per-case hook produce one failed case. In isolated mode, a completed native verdict feeds pass/fail criteria. Configure a criterion such as `fail>0%` to fail the CLI on any measured failure. Process and selection errors terminate the run. A graceful shrink waits for the retiring workers’ admitted cases and hooks. After shrinking to zero, increasing concurrency resumes the pending queue. Isolated mode rejects duplicate full titles, exclusive tests, shared `before` or `after` hooks, retries and Mocha configuration files or environment options. Use ordinary whole-suite execution when your fixture needs shared module or suite state.

## Scheduled NUnit and xUnit assemblies

Compiled .NET 8 assemblies with a repeated, concurrent or timed schedule expose concurrency and graceful stop on the local control channel. The control snapshot reports the requested target, the active native handles, and the number draining their current suite. Worker disposal acknowledges a decrease. Raising a zero target admits new handles in the same process. Finite schedules retain their total suite budget across a resize. [Scheduling, outcomes and qualification](dotnet-load.md).

## JMeter ramp updates

List `jmx-rampup` in `services` and set `enabled: true` in its module settings. Set `rampup_addr` to a loopback address, `rampup_port` to the controller port and `rampup_pass` to its shared authentication key. The default destination is localhost port 6000 and the default key is `miniperf`. The Python multiprocessing peer sends a protocol 4 or 5 dictionary containing numeric `concurrency`, `ramp_up_duration` in minutes and `ramp_up_steps`. A zero duration requests an immediate target. With positive duration and zero steps, each step changes the target by one user.

The service begins from the last observed group thread count for the first registered JMeter executor and sends the same requested property value to each local JMeter process. A run-owned init file sets `BM_CTG_Steps` to 1 and `BM_CTG_TargetLevel` to the selected integer. A Concurrency Thread Group can read the latter as `${__P(BM_CTG_TargetLevel,1)}`. A fixed thread count retains its configured value. The local service polls every half second, coalesces overdue stages, bounds commands at 100,000 users or steps and records delivered goals in `rampup.out`. A rejected peer stops polling and records its error in `rampup.err`. Python transport and authentication plus a real JMeter 5.6.3 property-bound group were exercised on Linux x64. Managed controller interoperability and simultaneous multi-engine load changes remain unqualified.

A controller can cancel the remaining ramp stages by sending a zero concurrency target. JMeter keeps the last delivered value. An idle poll leaves the original schedule in place.
