# Choose an executor

Set `execution[].executor` to the name in the first column. Use `scenario` to name a scenario or supply it inline. The registered adapters share the CLI, terminal and reporting pipeline. The native tool determines which observations are available. The following workloads have run on Linux.

[Compare seven local examples](../examples/engines/load-lab/README.md#compare-the-seven-targets) with the same Books server, including [k6 HTTP](../examples/engines/load-lab/README.md#k6-http) and [k6 browser](../examples/engines/load-lab/README.md#k6-browser). Check the setup and managed limits for the version you plan to use.

A local execution can also reference an existing script filename. A matching name in `scenarios` takes precedence. The CLI records inline workloads as named entries in `effective.json`. Existing managed scenario IDs and references still identify their measurements.

For an ordinary generated JMeter plan, `concurrency: {local: 2}` selects two local workers. JMeter truncates numeric fractions toward zero and assigns one worker when the truncated value is zero. For example, `0`, `0.5`, `-0.5` and `1.5` each select one worker, while `2.9` selects two. A value of `-1` stops before the first request. Decimal integer text such as `"2"` is accepted. Blank text and `"1.5"` fail validation. Both YAML booleans select one worker. These rules select worker count. Set `iterations: 1` to run the scenario once per worker. Live control and URL throughput profiles use their own concurrency settings.

## Native journeys and adapters

A native journey runs inside one engine process. Every step is a typed action, and a single per-user abort signal cancels it. The engine does not start a legacy runner, generate Python or drive Selenium.

Adapters are separate. An adapter wraps an external tool such as k6, JMeter, Locust or pytest, and it reports through the same pipeline. A journey reaches an adapter only through a `call` step or an `execution[].executor` entry. Adapter results map to the journey outcomes `passed`, `failed_assertion`, `failed_error_code`, `skipped`, `timed_out` and `uncertain`. The engine never reads an adapter's native report format directly.

`test/journey-native-purity.test.mjs` checks the boundary. It walks the engine's import closure and fails when a legacy runner, Python or Selenium module appears.

### Choose a throughput target

For local generated JMeter requests, set a target in requests per second. The timer plugin paces requests across the workers. Actual throughput depends on response time and available workers.

```yaml
execution:
  - executor: jmeter
    scenario: catalog
    concurrency: 2
    throughput: {local: 1.75}
    rampUp: 1s
    holdFor: 4s
scenarios:
  catalog:
    requests:
      - http://127.0.0.1:8080/catalog
```

JMeter accepts both `1.75` and `"1.75"`. It uses up to three decimal places. Use whole seconds for each phase and a positive total duration. A `250ms` ramp fails before any requests. The generated timer is unavailable for distributed execution, live control and existing JMX scripts.

Generated Gatling accepts millisecond ramps. Numeric `1.75` selects 1 request per second. Quoted `"1.75"` and targets that truncate to zero fail validation. For native k6 scripts, configure pacing in the script. The default shortcut mode warns when it ignores a positive YAML throughput target.


For a local JMX file, set `concurrency` to scale the enabled standard thread groups in proportion to their original sizes. For example, groups of 1 and 3 threads with `concurrency: 10` run with 2 and 8 threads. Each group rounds independently, with ties going to the even integer. Each positive group keeps at least one thread. MiniPerf warns if the resulting total differs from your target. Leave concurrency in the script for distributed runs, plugin thread groups or dynamic thread counts.

On an authored JMX, a positive integer `iterations` sets the main loop count of each enabled standard thread group. The runner creates a private temporary JMX beside the source to preserve relative file lookups, and removes it during cleanup. The input directory must permit creation of that temporary file. Setup groups, teardown groups and nested loops retain their authored counts.

In local sessions, each directly launched JMeter, k6, Locust or Molotov workload receives an absolute `GRACEFUL` path in the run's artifact directory. The paths start as absent. At shutdown the runner creates the last workload's marker, keeps it visible to shell shutdown hooks, and removes it before shell post-processing. Multiple concurrent executions therefore receive distinct paths. A hook can check its own workload's path without polling the other paths.

On Linux, interrupting a running JMeter workload requests native shutdown so a held sampler can finish and write its JTL. The runner verifies ownership of the local management socket before sending a command. JMeter has up to five seconds each for `Shutdown` and `StopTestNow`. Process-group termination handles an unavailable listener or an expired wait. An external SIGTERM selects the process termination path.

Ctrl-C ends a native run with a non-zero exit and keeps the requests the engine already wrote: k6, JMeter, Locust, Vegeta, Gatling, ApacheBench, Siege, Tsung, Molotov and Grinder report them. ApacheBench and Siege receive SIGINT so they write their results. Only the Grinder agent is signalled, so its workers can flush their data logs. Gatling buffers `simulation.log` in 8 KiB blocks, so the last unflushed requests are lost and a very short interrupted run can report none.

| Executor | Tested workload | Source of measurements |
| --- | --- | --- |
| `jmeter` | Generated HTTP flows and existing JMX, including assertions, loops, includes, variables and [CSV data sources](jmeter-csv.md) | CSV or XML JTL. A successful HTTP status can accompany a failed assertion. XML can supply the failed exchange. |
| `k6` | Generated HTTP and native JavaScript | Native HTTP duration points and tags. Script thresholds retain their own verdict. Generated HTTP can capture failed exchanges. |
| `gatling` | Java or Scala sources, [compiled JARs](gatling-generated.md#run-a-jar-compiled-against-gatling-395) or [generated HTTP requests](gatling-generated.md) | The 3.13.5 binary and 3.9.5 text simulation logs supply measured labels and durations. Every KO has a verdict. A failed check counts as an assertion failure. The implicit HTTP status check, transport errors and other messages count as errors. So does a check renamed with `.name(...)`, because Gatling logs only the custom name. |
| `locust` | [YAML requests](#run-a-locust-request-list) or a Python locustfile, including [resizable local sessions](live-control.md#authored-locust-http-sessions) | The request listener records individual requests, duration and native verdict. |
| `molotov` | Python scenario with multiple requests and processes | Worker events separate HTTP requests from scenario exceptions. [How the reader finalizes the last record](results.md#end-of-a-molotov-json-report). |
| `ab` | Fixed HTTP GET, including concurrent and keep-alive requests | A [pinned ApacheBench build](../examples/engines/apachebench/README.md) records each response status with its native timing and can capture failed exchanges. Stock GNUplot timings are sorted by duration. A single fixed-count plaintext HTTP request has an attributable status. A fixed plaintext run with or without keepalive can also classify a uniformly passing or failing population when the report proves complete, equal positive body lengths and contains every timing. Mixed outcomes, empty bodies, variable lengths, duration-based runs and HTTPS lack that proof. |
| `siege` | Native URL file or generated workload | Per-request native output includes duration, URL, size and HTTP status. Concurrency reflects the configured target. |
| `tsung` | Generated HTTP session | Protocol dump records include elapsed time and status. An explicit XML plan requires text protocol dumps for this reader. |
| `vegeta` | Rate-limited HTTP workload | Native results supply request latency, HTTP status or a transport failure. [Failed request capture](vegeta.md) can retain the measured response. |
| `grinder` | Jython script with an instrumented Test | Native data log records durations and counts errors. An error count alone leaves its cause unknown. |
| `selenium` | Native suite discovery, explicit runner or generated Chrome journey | Native case reports for scripts and measured request transactions for generated journeys. The generated Chrome capture can associate a failed HTTP exchange with its transaction. |
| `playwright` | Playwright Test project running Chromium | The JSON report carries final attempt status and measured steps. With Playwright Test 1.59.1, a single browser context can supply the first main-navigation HTTP status, connect time, latency and total response bytes. A browserless case supplies only its verdict code (200 or 500) to response-code criteria. Unavailable measurements stay absent. A case, a step and an HTTP exchange describe different populations. |
| `apiritif` | Python test file, directory or [generated HTTP scenario](apiritif-expressions.md) | Authored tests use pytest JUnit XML. Generated requests use Apiritif’s iteration verdicts and timers. |
| `pytest` | Python test file with pass, assertion failure, skip and setup failure | JUnit XML describes each case. Missing duration remains unavailable. |
| `junit` | Java sources, compiled classes or JAR | Native JUnit XML reports per iteration. |
| `testng` | Java sources, prepared test classes or JAR | MiniPerf’s TestNG listener saves a TSV under `testng-*/` in a separate artifacts directory. The direct TestNG command for prepared classes uses JUnit XML. |
| `mocha` | Node test suite, including a delayed final report | Mocha JSON records the native verdict and case duration. A runtime exception can remain unclassified. |
| `nunit`, `xunit` | .NET project or compiled test assembly | VSTest writes TRX. [Standalone and scheduled assemblies](dotnet-load.md) emit native case records. |
| `robot` | Robot suite with variables, tags and repeated iterations | Native output XML supplies case verdicts and nested keyword timings. The transaction view counts cases. Select the step tier to inspect executed keywords. `concurrency` does not add Robot users; use several `execution` entries to run suites in parallel. |
| `newman` | [Postman collection with variables](#run-a-postman-collection) | Newman JSON records HTTP response time and status separately from script assertions. Each collection item counts once, however many requests its scripts send. |
| `wdio` | WebdriverIO and ChromeDriver | The configured JUnit reporter supplies native case durations and verdicts. In Mocha suites, matching case observations identify Node and WebdriverIO matcher assertions. Untyped failures retain their native duration with an unknown failure subtype. |
| `external` | An explicit executable with an argument list | The runner preserves native process exit and output. A process that emits no measured test results produces an empty KPI stream. |
| `external-results-loader` | Reprocess retained test results | Reads native k6 JSON points, k6 CSV with Unix-second timestamps, supported JTL CSV/XML, Gatling text logs, ApacheBench TSV and aggregate LDJSON. For other formats, [choose a snapshot reader](#replay-a-completed-native-report). Only the observations present in the input can be recovered. |

`pbench` and `scalable` are not built-in executors. A `pbench` executor fails before any request, although a final report can accept `pbench` request results. A `scalable` executor fails before any request unless a module entry registers it with `class` set to a JMeter executor class. In that case it runs JMeter natively against the target, which a replay never does.

Robot publishes each completed case during the run, including skips. If the suite exits unexpectedly, the last interrupted case contributes no invented measurement. Multiline failures have a short first-line message and a separate sanitized trace. Use `output.xml` for offline import.

For mixed Selenium directories, specify `runner` on the execution. Without an override, Java and JAR inputs take priority over Python. A sibling `testng.xml` or an explicit `testngXml` selects TestNG. Otherwise Java uses JUnit. Python, Ruby (unsupported), JavaScript, .NET and TypeScript follow in that order. Use `executor: playwright` to select Playwright explicitly.

For JUnit, pass class or method names with `runItems: ["demo.BookTest#checkout"]`. Select tags with `includeCategories` and `excludeCategories`. Add dependencies with `additionalClasspath`. Source compilation and repeated suites require a JDK. Each iteration finishes before the duration limit is checked. For JVM tests, set `modules.junit.consoleJar`, `modules.testng.testngClasspath` and `modules.testng.testClass` as needed. The same options accept `console-jar`, `testng-classpath` and `test-class`. Class names and paths stay literal.

### Compile a Java suite for one run

Use a JDK with `java`, `javac` and `jar` from the same installation. Put TestNG 7.10.2 and its dependencies on `CLASSPATH` as described in the [TestNG source guide](testng-source.md). Save this class as `src/demo/BookTest.java`.

```java
package demo;

import org.testng.Assert;
import org.testng.annotations.Test;

public class BookTest {
    @Test public void checkout() {
        Assert.assertEquals(2 * 15, 30);
    }
}
```

Save the following as `books.yaml` and run `miniperf -n books.yaml`. The selection uses the fully qualified class name. Expect a single passing method.

```yaml
execution:
  - executor: testng
    scenario: books
    iterations: 1
scenarios:
  books:
    script: src  # Directory containing demo/BookTest.java.
modules:
  testng:
    testClass: demo.BookTest
    workingDir: unit  # Private build directory for this execution.
    jarName: books.jar
```

Source compilation normally uses `classes/compiled.jar` under a temporary run directory. Both JUnit and TestNG accept `workingDir` and `jarName` (also `working-dir` and `jar-name`). Give each a single name without path separators. The archive is temporary and the next compilation builds a fresh copy. Selecting a source class rebuilds it even when an older class file sits beside it. To use precompiled bytecode, point the scenario at a JAR or a directory containing only compiled classes. Keep your tests outside the runner helper names `MiniPerfJUnit` and `io.miniperf.testng.SuiteRunner`.

For a bridge project, the executor names are `remote-jmeter`, `remote-selenium`, `remote-junit`, `remote-pytest` and `remote-playwright`. Loopback protocol fixtures exercised the bridge contract. Live provider qualification is open. [Bridge setup and accepted input modes](remote.md)

Use the same result filter across engines. Unknown outcomes can still have measured latency. A case with known failure and missing duration can still affect a failure criterion. Choosing the passed population keeps only measurements whose outcome has been established. [Result semantics](results.md) · [Functional input and output details](functional-capabilities.json) · [Which workloads can grow and drain](live-control.md) · [Native tool installation](native-tools.md)

Generated Selenium scenarios accept native pointer actions (`doubleClick`, `contextClick`, `mouseDown`, `mouseUp`, `mouseMove`, `mouseOver`, and `mouseOut`), `submit`, `keys`, and `pauseFor`. For example, `doubleClickByID(canvas)` double-clicks the named element and `pauseFor(150ms)` waits within the measured transaction. Use `keysByID(field): KEY_BACKSPACE` to send a WebDriver key without clearing the input. The structured action form uses the same locator list as `click`.

Generated journeys and Python suites accept `concurrency`, `iterations`, `rampUp` and `holdFor`. Each user runs each repeat in its own pytest process and browser, with fresh variables. `holdFor` starts after `rampUp`, and journeys already running then are allowed to finish. With `iterations` as well, the first limit reached ends the run. `throughput` and `steps` are rejected. A Python suite with `runner: pytest` runs once as a whole suite instead. It takes `concurrency` but rejects `iterations` above 1, `rampUp` and `holdFor`.

### Branches, loops, frames and windows

Generated Selenium uses Chrome by default. Set `browser: firefox` in the scenario for Firefox. Point `modules.selenium.geckodriverPath` (or `geckodriver.path`) and `firefoxBinary` at local executables when they are not on the default path. Failed response capture and the proxy recorder require Chrome. Firefox and Safari report when capture is unavailable. Edge is not generated.

For **Safari on macOS**, enable Remote Automation for Safari and install pytest and Selenium. Run the [cart example](#capture-the-viewport-after-a-fallback-click) with `miniperf cart.yaml -o scenarios.cart.browser=safari -o modules.selenium.headless=false`. The generated Selenium test opens a visible window through `/usr/bin/safaridriver`. Use one user per Mac. Set `modules.local.capacity: 1` to run multiple Safari scenarios in sequence. Omit Chrome and Firefox paths, vendor capabilities and `noSandbox`. On other operating systems the run fails before launching a worker. Safari qualification on macOS is pending. Playwright’s `webkit` remains a separate browser choice.

```yaml
# part of a file
scenarios:
  shop:
    browser: firefox
    variables: {mode: express}
    requests:
      - url: http://127.0.0.1:8000/
        actions:
          - loop: page
            start: 1
            end: 3
            do: ['go(http://127.0.0.1:8000/page/${page})']
          - if: "'${mode}' === 'express'"
            then: ['clickByID(express)']
            else: ['clickByID(standard)']
          - foreach: row
            locators: [{css: li.item}]
            do: ['clickByElement(row)']
          - switchFrame(payment)
          - typeSecretByID(card): '${card}'
          - switchFrame(relative=top)
          - openWindow(http://127.0.0.1:8000/terms)
          - closeWindow()
          - switchWindow(0)
```

- `if` takes a JavaScript expression evaluated in the page, with `then` and an optional `else`.
- `loop` counts from `start` to `end` inclusive. `step` defaults to 1 and may be negative. The loop variable stays readable as `${page}`.
- `foreach` visits every element matched by the first locator that matches. `byElement` targets the current element, and `[{byElement: row}, {css: button}]` searches inside it. `waitForByElement(row, visible)` waits on that element. `foreach` does not accept `shadow` locators.
- `switchFrame` accepts a name, `index=N`, `id=...`, `relative=parent` or `relative=top`. `switchWindow` accepts nothing (newest), an index, a window name or `win_ser_NAME`.
- `drag` (`source`, `target`), `resizeWindow(width,height)`, `maximizeWindow()`, `clearCookies()`, `echoString(text)` and `typeSecret` are available. Page dialogs use `assertDialog(alert|confirm|prompt): message`, `answerDialog(alert|confirm|prompt): value` and `alert: OK` or `alert: Dismiss`. Place `answerDialog` after a `go` and before the step that opens the dialog. Use `'#Ok'` for an alert, `'#Ok'` or `'#Cancel'` for a confirm and the text to enter for a prompt. `alert` handles a dialog that has no queued answer. `scriptEval("code")`, `assertEval("expression")`, `storeEval(name): expression` and `editContentByID(id): text` are accepted as shorthand. A scenario with `typeSecret` withholds variable-derived labels and failure details, and its literal text is masked in saved configuration and logs. Values under `variables` are saved as written unless their name looks sensitive, such as `password` or `token`.
- `default-address` prefixes relative request URLs. `think-time` pauses at the end of each transaction and is part of its measured time. `capabilities` are passed to the browser. All `goog:chromeOptions` entries reach Chrome, including `args`, `binary`, `prefs`, `excludeSwitches`, base64 `extensions` and `mobileEmulation`. `moz:firefoxOptions` accepts `args`, `binary` and `prefs`; other keys are rejected before launch.

`loopOverData`, `include-scenario`, `transaction` and `set-variables` blocks are rejected before launch.

For generated Selenium steps, use an ordered locator list. For example, these checks verify two separate elements.

```yaml
actions:
  - type: assertText
    locators: [{by: id, value: renewal}, {by: css, value: "output.status"}]
    param: Renewed
  - type: assertText
    locators: [{by: id, value: tier}, {by: css, value: ".plan"}]
    param: Annual
```

You can combine `{by: css, value: ".plan"}` and older `{id: tier}` entries. Reads and assertions keep the first attached match, even if its text is wrong. When multiple targets are listed, clicks and typing skip hidden or disabled controls. A dispatched click is never repeated. A negative wait requires all alternatives to clear the condition. Keep shadow paths separate from ordinary alternatives.

## Capture the viewport after a fallback click

On a local test page with a cart button, try the ID first and a CSS selector second. Replace the URL with your page and save this as `cart.yaml`. Run `miniperf cart.yaml` with Chrome, ChromeDriver, pytest and Selenium installed.

```yaml
execution:
  - executor: selenium
    scenario: cart
modules:
  selenium:
    headless: true
scenarios:
  cart:
    browser: Chrome
    requests:
      - label: Open cart
        url: http://localhost:8080/books  # Your test page.
        actions:
          - type: click
            locators:  # First ready match wins. Only one click is sent.
              - {id: cart}
              - {css: "button.cart"}
          - screenshot(cart.png)  # Capture before the assertion.
          - assertTitle(Cart)
```

Look for `cart.png` under `selenium-screenshots-*` in the run artifacts. Use `screenshot` for an automatic name. Choose unique PNG filenames without directories. A named screenshot inside `loop` or `foreach` is saved as `cart.png`, `cart-2.png` and so on. An assertion stops the remaining actions in its transaction. Set `skipOnFailure: true` on the scenario to skip later transactions as well. To apply this to all generated browser journeys, set `modules.apiritif.skipOnFailure` to true. A scenario can override the default with `skipOnFailure: false`. Screenshots include visible page data. Use a test account and review captures before sharing.

## Check runtime AI step outcomes

A runtime AI step takes a fresh masked viewport and DOM/ARIA observation, asks the provider for one typed decision and applies it locally. Typed text and variable reads never leave the runner. Element references only work for the observation that issued them. Each step writes one receipt with the original `invocationId`, the outcome and a reason code, even when recording is off. Receipts contain timings (`aiMs`, `actionMs`, `driverMs`, `appMs`) and no pixels, typed text or page values.

```yaml
- ai:
    mode: runtime
    action: assert   # act, type, read or assert
    instruction: The cart total is visible and no error banner is shown.
```

| Reason code | Outcome | What to do |
| --- | --- | --- |
| `RUNTIME_AI_ASSERTION_FALSE` | assertion failed | The page does not match the instruction. Fix the application or the instruction. |
| `RUNTIME_AI_EVIDENCE_UNAVAILABLE` | operational failure | The screenshot could not be captured or exceeded 2 MiB. Reduce the viewport or page weight. No provider call is made. |
| `RUNTIME_AI_PROVIDER_UNAVAILABLE` | operational failure | The provider failed or returned an invalid decision. Check credentials and provider status. |
| `RUNTIME_AI_PROVIDER_REFUSED` | operational failure | The provider declined to answer. No action ran. Change the instruction or provider. |
| `RUNTIME_AI_TARGET_CHANGED` | operational failure | The page changed or a reference came from an older observation. Nothing was clicked. |
| `RUNTIME_AI_ACTION_UNCERTAIN` | operational failure | A click or type may have applied. It is never replayed. Check the application state. |
| `RUNTIME_AI_CANCELLED` | operational failure | The run stopped before the decision finished. |

[Error codes](errors.md) lists every other runtime AI code, including uncertain verdicts, budgets and limits.

## Run pytest with multiple workers

```yaml
execution:
  - executor: pytest
    concurrency: 2
    iterations: 1
    scenario:
      script: suite
```

With two workers, pytest-xdist distributes groups of tests by Python module or class
(`--dist=loadscope`). Each collected test runs once. A single group may leave a worker
idle. The managed installation includes xdist. If you supply your own pytest command,
install pytest-xdist in the same environment. One worker runs ordinary pytest.

Use `concurrency: auto` to let pytest-xdist choose the worker count on the execution host. For a fixed count, MiniPerf caps the request at the controller’s logical CPU count, even for [remote pytest](remote.md). A single test module or class can still run on just one worker.

To select tests, place `additionalArgs` inside the scenario. The following command line selects tests matching the keyword expression and the marker expression. Each expression stays a single argument.

```yaml
execution:
  - executor: pytest
    concurrency: auto
    scenario: smoke
scenarios:
  smoke:
    script: tests
    additionalArgs: '-k "checkout and not expired" -m small'
```

You can supply one `-k` expression, one `-m` expression or both. MiniPerf rejects other flags, duplicate selectors and malformed quoting before launch. The older spelling `additional-args` works too. Use one spelling per mapping. Case isolation has its own scheduler and cannot combine with these selectors.

Functional results distinguish a skipped test from a broken setup. Performance
statistics omit skipped tests and count setup failures as errors. Use the separate
`caseIsolation` option for live control over individually launched cases.

## Repeat a Mocha suite

Use a repeat count when the same journey needs to run several times in one Node.js process. For this example, install Mocha with `npm install --save-dev mocha@11.1.0` and save the following as `books.test.cjs`.

```javascript
const assert = require('node:assert/strict');

describe('Book cart', () => {
  // Start with an empty cart each time the suite is loaded.
  const cart = [];
  it('adds one book', () => {
    cart.push('Forest');
    assert.deepEqual(cart, ['Forest']);
  });
  it.skip('redeems a future promotion');
});
```

Save the workload as `books.yaml` in the same folder.

```yaml
modules:
  mocha:
    command: ./node_modules/.bin/mocha # Use this project's Mocha.
execution:
  - executor: mocha
    scenario: cart
    iterations: 3 # Each pass runs the complete file.
scenarios:
  cart:
    script: books.test.cjs # Use an explicit file for CommonJS or ESM.
```

Run `miniperf books.yaml`. Each pass produces one passing case and one skipped case. Expect three measured transactions. Add `holdFor: 30s` beside `iterations` to stop after the first limit is reached. The runner checks time between complete passes. A failed assertion becomes a failed sample. Add a pass/fail criterion if it should also fail CI.

Use a file or a directory of direct `.js` children. MiniPerf clears newly loaded CommonJS modules between passes. It reloads ESM entry files, but Node caches their imported dependencies. Scheduled execution rejects implicit Mocha configuration, extra CLI options and parallel workers. For independent cases that need live scaling, use `caseIsolation: true` with a single file instead.

## Choose Playwright measurements

```yaml
execution:
  - executor: playwright
    concurrency: 1
    iterations: 2
    scenario: shop
scenarios:
  shop:
    script: checkout.spec.js
    reportGranularity: step-leaf
    reportExcludePrefix: "setup:"
```

This runs each test twice. For an ordinary suite MiniPerf sets the worker count
from `concurrency` and repeats each test `concurrency × iterations` times.
Isolated cases use their own scheduling. Choose the unit to measure for each attempt.

| reportGranularity | For a test called Checkout with an outer Pay step containing two Confirm steps |
| --- | --- |
| `test` | One Checkout measurement |
| `step` | One Pay measurement |
| `step-leaf` | Two Confirm measurements, even with identical labels |
| `auto` | One Pay measurement, or Checkout when no top-level user step survives |

Use Playwright's `test.step` for named steps. The prefix is case-sensitive and
excludes matching tests and entire matching step trees. Skipped tests have no test row. If a test calls `test.skip()` after finishing a measured step, that step still appears. MiniPerf orders overlapping steps by completion time and omits unfinished steps, including those interrupted by a timeout.
An assertion outside the measured steps adds a zero-duration
`__untracked_failure__` when no selected step already records the failure.
A completed failing attempt contributes to the results. Interrupted runs and
missing or malformed reports remain execution errors.

The same options work with `remote-playwright`. You can spell them
`report-granularity` and `report-exclude-prefix`. Choose one spelling per option
in each mapping. Unknown modes fail validation. With no reporting options and
no repeats, MiniPerf retains the final attempt and its nested step timings.
Set `reportGranularity: auto` explicitly to select measurements even for a single run.

### Record Playwright steps alongside MiniPerf results

On a worker configured for recording, the host can append its Playwright reporter to the MiniPerf reporter list. MiniPerf keeps the JSON results, navigation metrics and any isolated case checks. The host owns recording files and their upload. For example, a test named `Checkout` can record an `Open cart` step while `reportGranularity: test` counts one checkout.

Use `modules.playwright.caseIsolation: true` or `modules.playwright.case-isolation: true` for independently scheduled tests. Discovery lists cases without recording them. Keep recording directories separate for independent Playwright processes because each process starts numbering worker slots at zero.

For a host integration, set `MINIPERF_PLAYWRIGHT_REPORT_DIR` only when supplying a compatible per-slot network metrics producer. MiniPerf reads one complete new context record for the current attempt from `.maxoperf-netmetrics.pw-<slot>.jsonl`. Ambiguous or partial records leave network measurements unavailable. The legacy report directory setting remains a fallback. Local runs use built-in browser instrumentation when no directory is configured. Keep preloads, reporter paths and recording permissions under host control.

## Run a Postman collection

Save your Postman collection as `orders.json`. In the collection, use `{{baseUrl}}/orders/{{orderId}}` as the request URL and set the `X-Region` header to `{{region}}`. Start your local API and save this configuration as `orders.yaml`.

```yaml
execution:
  - executor: newman
    scenario: orders
    iterations: 2
scenarios:
  orders:
    script: orders.json
    environment:
      baseUrl: http://127.0.0.1:8080
      orderId: '17'
    globals:
      - {key: region, value: west, enabled: true}
    timeout: 5s
    thinkTime: 250ms
```

Newman uses the nearest folder in the case label. A request named `read` under `Outer/Catalog` becomes `Catalog/read`. Root requests keep just their name. Older JSON reports without folder metadata keep the original request label.

Run `miniperf orders.yaml`. Newman repeats the collection twice, waits 250 milliseconds between requests and gives each request five seconds to finish. You can also write `think-time`. Use one spelling per scenario.

Both `environment` and `globals` accept a mapping, a list of Postman variable entries or a path to a local JSON export containing a `values` array. Use each variable name once per scope. Names stay literal, so `orderId` and `order-id` can hold different values. To use an export, replace the entire environment mapping with `environment: dev.postman_environment.json`. Resolve relative paths from the project directory.

The runner stages the two scopes in separate private files and removes them after the run. Use non-sensitive examples in YAML. Inline values may appear in effective configuration, and the collection can include resolved values in requests or reports. Check case verdicts separately from process exit. To fail a run on any failed assertion, add a `passfail` reporting rule with `criteria: ['fail>0']`.

## Run Siege and ApacheBench locally

With Siege and ApacheBench on your path, save this as `classic.yaml` and run `miniperf classic.yaml` against your local HTTP service. Each executor issues four requests. Use different scenario names to see both in the report.

```yaml
modules:
  siege:
    cmdline: --no-parser --no-follow
execution:
  - executor: siege
    scenario: catalog
    concurrency: 2
    iterations: 2
  - executor: ab
    scenario: health
    concurrency: 2
    iterations: 2
scenarios:
  catalog:
    variables:
      ITEM: books
    headers:
      X-Scope: catalog
    requests:
      - http://127.0.0.1:8080/$(ITEM)
  health:
    timeout: 1200ms
    requests:
      - url: http://127.0.0.1:8080/health
        keepalive: false
```

Siege expands `$(ITEM)` from the generated URL file. A scenario `script` selects a native Siege URL file and takes precedence over `requests` and generated variables. Put native variable definitions in that file. Iterations take precedence over `hold-for`. Use scenario `think-time` for delay. Otherwise MiniPerf selects benchmark mode.

For a custom Siege configuration, set `rc-file: custom.rc` on the execution. Both input paths resolve from the project directory. Keep verbose CSV output with full URLs and display IDs enabled. Disable timestamp prefixes. MiniPerf rejects unreadable records and empty reports. Use trusted configuration files and flags. MiniPerf splits `modules.siege.cmdline` on spaces and passes the arguments directly to Siege. Native flags can change the workload or output format.

ApacheBench uses the first request and requires GET. Keep-alive defaults to enabled. A request setting overrides the scenario setting. The timeout rounds up to whole seconds. A hold duration replaces the fixed request count. For exact status per request in mixed runs, use the [instrumented binary](../examples/engines/apachebench/README.md).

## Share a target across generated requests

For a portable JMeter, k6 or Locust request list, set `default-address` on the scenario to a lowercase HTTP or HTTPS origin with an optional port, such as `https://library.example:8443`. Leave off the trailing slash. Use paths like `/api/books` or absolute URLs on that same origin. Omit the setting for standalone absolute URLs and for portable script scenarios. See the [URL rules and loopback example](../site/guides/pack-requests.md#share-an-origin-across-requests).

## Adjust a supplied JMeter test plan

A scenario with `script: plan.jmx` accepts `modifications`, `properties`, `variables` and `headers`. MiniPerf edits a private copy beside the original and removes it after the run.

```yaml
execution:
  - scenario: shop
    concurrency: 50
    ramp-up: 1m
    hold-for: 5m
scenarios:
  shop:
    script: plan.jmx
    properties: { log_level.jmeter: DEBUG }
    variables: { home_label_name: Bookshop }
    headers: { X-Load-Test: "yes" }
    modifications:
      disable: [Constant Timer]
      set-prop: { "Home page>HTTPSampler.path": /new }
```

Both generated and supplied plans accept scenario `properties`. A `data-sources` path such as `${__P(csv_file)}` resolves at preparation time when that property is configured. `modules.jmeter.system-properties` passes Java system properties, such as proxy settings, through a private file. Local runs ignore execution `locations` with a warning.

`enable` and `disable` match element names with `*`, `?` and `[...]`. A name that matches nothing produces a warning. `ramp-up` and `hold-for` take whole seconds and apply to enabled standard thread groups. With either option and no `iterations`, the group loops until the schedule ends. `throughput` overrides are not supported for a supplied plan, and distributed runs take no load overrides.

## Set HTTP defaults and upload files with JMeter

For a local generated workload, save a small text file named `note.txt` beside `upload.yaml`. Use a local test server that accepts a multipart POST at `/upload` and a raw PUT at `/note`. Run `miniperf -n upload.yaml`.

```yaml
execution:
  - executor: jmeter
    scenario: upload
    iterations: 1
scenarios:
  upload:
    defaultAddress: http://127.0.0.1:8080
    httpDefaults: standard
    retrieveResources: false  # Keep traffic to the two authored requests.
    requests:
      - url: /upload
        method: POST
        body: { title: Forest }
        uploadFiles:
          - { param: attachment, path: note.txt, mimeType: text/plain }
      - url: /note
        method: PUT
        headers: { Content-Type: text/plain }
        bodyFile: note.txt
```

The standard profile enables the cache, cookie and DNS managers, with 30-second connect and response timeouts. Cache resets each iteration. Each thread retains its cookies. The DNS manager sets the JMeter JVM's `sun.net.inetaddr.ttl` to zero. Disable managers independently with `storeCache`, `storeCookie` and `useDnsCacheMgr` on the root scenario. Without the profile, the managers remain off unless enabled individually.

**Check resource destinations before enabling this profile.** Standard mode also fetches embedded resources with four concurrent downloads. A page can link to other hosts. Use `retrieveResources: false` to disable these requests or set `retrieveResourcesRegex` to filter URLs and `concurrentPoolSize` to adjust the pool. In standard mode included HTTP scenarios inherit these options, `timeout` and `contentEncoding`. Local values take precedence. Individual requests can override timeout and character encoding.

A POST accepts multiple named files and optional form fields. A PUT uses the first upload as the raw entity and ignores its parameter name and any remaining files. Supply `mimeType` for the exact media type. Common extensions have built-in defaults and unknown extensions use `application/octet-stream`. A nonempty upload list takes precedence over `bodyFile`. Without uploads an inline body takes precedence, including an empty string. GET ignores `bodyFile`. POST, PUT, PATCH and DELETE stream the original file bytes.

Use literal local file paths. Relative paths resolve from the project directory and configuration search paths. Upload only files you intend to send. These options apply to generated JMeter HTTP workloads. They do not add local file uploads to managed portable projects.

## Check generated JMeter responses

Run [the assertion example](../examples/engines/load-lab/jmeter-assertions.yaml) from the repository root with Java and JMeter available. In one terminal start the local Books server.

```sh
node examples/engines/load-lab/server.mjs
```

In a second terminal, run two requests and inspect the results.

<!-- file: examples/engines/load-lab/jmeter-assertions.yaml -->
```yaml
# Local generated HTTP checks. Start node examples/engines/load-lab/server.mjs first.
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1
    iterations: 1
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    requests:
      - url: /?item=atlas
        label: Find atlas
        assert:
          - subject: http-code
            contains: 200
          - subject: headers
            contains: 'Content-Type: text/html'
            regexp: false
          - contains: ['<h1>Books</h1>', '<p id="item">atlas</p>']
            regexp: false  # Match both strings literally.
          - contains: 'out of stock'
            not: true
      - url: /missing
        label: Missing book
        assert:
          - subject: http-code
            contains: '^404$'
            assumeSuccess: true  # Replace the normal HTTP verdict with this check.
reporting:
  - module: passfail
    criteria: ['fail>0']  # Fail the run if either request fails.
```

```sh
miniperf -n -o settings.artifacts-dir=./artifacts/checks examples/engines/load-lab/jmeter-assertions.yaml
miniperf inspect ./artifacts/checks --plain
```

Expect two transactions and zero failures. The first request checks the HTTP status, response headers and HTML. The second requests a missing path and expects HTTP 404. The lab server only logs requests to `/`, so use the report to verify both transactions.

```yaml
# On an individual generated HTTP request
assert:
  - subject: http-code
    contains: '^404$'
    assumeSuccess: true
```

JMeter normally treats HTTP 404 as a failure even when a pattern matches its status. Use `assumeSuccess` only with an explicit expected status. MiniPerf resets the original HTTP verdict once before checking the list, so a later check cannot erase an earlier failure.

To exercise a failure, change the expected status to `'^410$'` in a copy. Expect one failed transaction and exit code `3` from the example's `passfail` rule. Without a failure criterion, a completed JMeter process can exit successfully with failed samples. Inspect the results even when the command succeeds.

These checks run on local generated JMeter HTTP requests. Frozen load bundles reject `requests[].assert`. For a managed test that checks an exact status, use a [portable JMeter API project](#export-a-portable-jmeter-api-project). Keep body and header assertions in the local test until you can preserve them in the target format.

## Run a Locust request list

Start a local HTTP service that returns 200 on GET /health and accepts POST /form. Save the following as `load.yaml`, install Locust in your active Python environment and run `miniperf -n load.yaml`. Set `MINIPERF_LOCUST_PATH` to select a specific Locust executable.

```yaml
execution:
  - executor: locust
    scenario: smoke
    concurrency: 1
    iterations: 3
    hold-for: 10s
scenarios:
  smoke:
    default-address: http://127.0.0.1:8080
    headers:
      X-Scope: global
    requests:
      - url: /health
        assert:
          - subject: http-code
            contains: ['200']
      - url: /form
        method: POST
        headers:
          X-Scope: local
        body:
          value: form
```

This sends GET, POST, GET. Each client request consumes one of the shared `iterations × concurrency` slots. A redirect chain uses one slot. Nested `transaction` groups execute their `do` lists in order and emit individual request samples. The budget applies to local HttpUser and FastHttpUser clients. Custom transports and distributed Locust workers are outside this guarantee.

The time limit includes ramp-up and hold time, rounded down to whole seconds. A ramp starts users at concurrency divided by ramp seconds. With just a duration the test runs until time expires. With just iterations the default deadline is ten seconds. With neither setting the default budget is one request per user across the group. When both limits apply, the first one reached stops execution.

Use absolute HTTP(S) URLs or paths beginning with a single slash under `default-address`. Request headers override scenario headers case-insensitively. Set `timeout` (default 30 seconds), `follow-redirects` (default true) or `think-time` on a scenario or request. Set `keepalive: false` on the scenario to send Connection close. A mapping body sends form data. A text body overrides a project-relative UTF-8 `body-file`. Protect the generated `requests.json` in the artifacts directory because it contains resolved headers and bodies.

A string assertion searches the response body as a Python regular expression. Use `regexp: false` for literals, `not: true` to exclude matches or `subject: http-code` to inspect the status. To check a response header, use `assert: [{subject: headers, contains: "X-State: ready", regexp: false}]`. Locust joins the response header pairs with line breaks. Matching preserves case. Use `(?i)` in a regex to ignore it. Failed assertions retain the HTTP status in response code counts and are reported as `failed_assertion`, but like the reference runner they alone do not change the exit code: a request that expects HTTP 404 and receives 200 records the failure and exits 0. Real request errors such as connection failures and HTTP error statuses still exit 1. Add a failure criterion such as `fail>0` to fail the run on assertions. It exits 3. Locust measures no transactions, so a criterion that judges transactions, the default, judges each Locust request. `tier: request` selects the same requests. A request that expects 404 and receives 404 passes. The ramp never starts more than the configured request budget, so two users with 15 iterations each send exactly 30 requests. For extraction, use [portable Locust API steps](#export-a-portable-locust-api-project).

For local Python tasks replace the scenario with `script: work.py` and an optional `default-address`. [Live resizing](live-control.md#authored-locust-http-sessions) requires a timed Python scenario without a request cap.

### Rotate search terms in generated Locust requests

Save a UTF-8 `books.csv` with a `title` header and two rows, `C++` and `Maps & Trails`. Put this file next to the YAML. Start `node examples/engines/load-lab/server.mjs` from the repository root. In another terminal run `miniperf -n search.yaml` from the directory containing both files.

```yaml
# search.yaml
execution:
  - executor: locust
    scenario: search
    concurrency: 1
    iterations: 3
scenarios:
  search:
    dataSources: [books.csv]
    requests:
      - url: http://127.0.0.1:8787/?q=${csv.title} # Entire query value
        label: Search books
```

Check the server log for the first title, the second and then the first again. The worker shares one cursor across users and consumes a row per client request. Supply raw values and let MiniPerf URL-encode them. Use one adjacent public CSV with unique ASCII identifier headers. Keep private data out of query strings. The scenario also accepts `data-sources`.

Set scenario `dataOffset: 1` locally to begin with the second row. Omit the offset in [portable plans](../site/guides/pack-requests.md#package-a-generated-locust-request-list). Managed workers receive consecutive ranges of request positions. CSV input excludes Locust master mode and error body capture.

## Coordinate Locust workers

Use `master: true` to run a Locust controller and connect workers you start yourself. Install the same Locust version on each machine. For a loopback check, start an HTTP service on port 8080 that returns 200 for `/health`. Save this file as `work.py` next to `load.yaml`.

```python
from locust import HttpUser, constant, task

class Shop(HttpUser):
    wait_time = constant(1)

    @task
    def health(self):
        self.client.get("/health")
```

```yaml
execution:
  - executor: locust
    scenario: shop
    master: true
    workers: 2
    concurrency: 4
    holdFor: 30s
    env:
      LOCUST_MASTER_BIND_HOST: "127.0.0.1"
      LOCUST_MASTER_BIND_PORT: "5557"
      LOCUST_EXPECT_WORKERS_MAX_WAIT: "60"
scenarios:
  shop:
    defaultAddress: http://127.0.0.1:8080
    script: work.py
```

Run `miniperf -n load.yaml`. In two more terminals, run the following command once per terminal.

```sh
locust -f work.py --worker --master-host 127.0.0.1 --master-port 5557
```

MiniPerf defaults to a loopback controller with a 60-second wait for workers. For separate hosts, choose a reachable private bind address on a trusted network and use a target URL reachable from each worker. Distribute the same script and dependencies to all workers. For generated scenarios, copy `generated_locust.py` and its adjacent `requests.json` from the execution artifact directory and use that Python file on the workers.

**Check the load before starting.** The imported master schedule divides concurrency by the expected worker count and rounds up. The example asks Locust for two total users across two workers. Five configured users with two workers yield three total users. Ramp rate and the optional iteration limit use that adjusted count. Workers report in batches, so stopping at a request limit can overshoot. Use a timed run for predictable duration. Local live resizing requires a local runner.

Inspect the completed run with `miniperf inspect ARTIFACT_DIRECTORY --tier=request`. MiniPerf merges repeated worker reports at shutdown, including late arrivals for earlier seconds. Counts and failure totals come from Locust. The reader apportions elapsed time and bytes across seconds by request count, preserving report totals. Concurrency reflects the worker's user count at reporting time and can reach zero on shutdown. Locust supplies error text per batch. Per-request status codes, bodies, variance and percentiles are unavailable. The reader limits worker reports to 64 MiB per execution.

### Replay completed master deltas

Save the master's `samples.jsonl` after the last worker exits. The live runner and offline reader both use `LocustWorkers` to accumulate late counts and replace the concurrency gauge for each reporting worker. A repeated input line adds work again. Keep each delta once. The request listener and master write different records to the same filename.

```yaml
execution:
  - executor: external-results-loader
    dataFormat: locust-workers  # Only completed master deltas
    dataFile: samples.jsonl     # No connection to the original workers
```

Run `miniperf -n -q -o settings.artifactsDir=replayed master.yaml` after saving the YAML as `master.yaml`. Compare `miniperf inspect replayed --tier=request` with the original. Use counts and averages for criteria when timing is available. The file lacks individual durations, so a p95 threshold cannot be evaluated.

For the SDK, call `await readLocustWorkers(buffer, scenarioId, scenarioRef, signal)` from `@maxoperf/miniperf`. The reader returns validated KPI and error events. A malformed record rejects the whole batch. A master file can contain up to 64 MiB with 8 MiB per line. The aggregate output limit is 100,000 rows and 64 MiB. Do not mix master deltas into individual-sample manifests or supply additional error files. For a single local runner, choose `locust-requests`.

## Choose the k6 schedule

For a native k6 project, decide where to define the workload. Use `load-source: script` to keep scenarios, arrival rates and stages in JavaScript. This works even if the script imports its options. Save this project as `load.yaml` beside `work.js` and run `miniperf load.yaml` with k6 on your path.

```yaml
execution:
  - executor: k6
    scenario: checkout
    load-source: script
scenarios:
  checkout:
    script: work.js
```

```js
import http from 'k6/http';

export const options = {
  scenarios: {
    checkout: {executor: 'shared-iterations', vus: 2, iterations: 4}
  }
};

export default function () {
  http.get('http://127.0.0.1:8080/health');
}
```

Expect four requests in total. With script scheduling, remove execution-level load fields and native scheduling flags from `modules.k6.cmdline`. MiniPerf passes no load shortcuts. Native k6 configuration and environment variables still apply.

To take control from YAML, replace the execution block with this one. Expect twelve total iterations, with three virtual users sharing the work.

```yaml
execution:
  - executor: k6
    scenario: checkout
    load-source: yaml
    concurrency: 3
    iterations: 4
```

| YAML settings added to this execution | Native k6 arguments |
| --- | --- |
| None | `--vus 3 --iterations 12` |
| `hold-for: 5s` | `--vus 3 --duration 5s` |
| `ramp-up: 2s` and `hold-for: 5s` | `--stage 2s:3 --stage 3s:3` |

With either explicit load source, remove native schedule flags such as `--vus`, `--stage`, `--duration` and `--iterations` from `modules.k6.cmdline`. Conflicts stop preparation before traffic starts. For this adapter the hold includes the ramp. The local adapter ignores iterations on a timed run and rounds durations down to whole seconds. A [portable timed script](../site/guides/pack-requests.md#package-a-timed-native-k6-script) requires exact seconds and rejects an iteration count. A positive duration below one second or a negative second stage fails before launch. The run log prints the schedule arguments MiniPerf generates and warns about ignored or rounded settings. YAML `throughput` and `steps` have no native shortcut. Define those profiles in the script and select script scheduling.

For a native script with no `load-source`, a literal `externally-controlled` anywhere in the entry file, even in a comment, leaves scheduling to k6. Otherwise MiniPerf uses YAML shortcuts, defaulting to one iteration per configured virtual user.

**k6 browser.** A script that imports `k6/browser` needs its own `options.scenarios`, which k6 discards when it receives load flags. MiniPerf passes none, and a local run stops if the execution also sets `concurrency`, `iterations`, `hold-for`, `ramp-up`, `throughput`, `steps`, `live-control` or `load-source: yaml`. Managed runs use `loadSource: script` as described below.

**Scripts without `k6/http`.** Each completed iteration is reported as one transaction named after its scenario. A script that imports `k6/http` and sends no request fails.

**Script errors.** Uncaught exceptions and rejected promises fail the run even though k6 exits with code 0.

**Checks, custom, browser and protocol metrics.** Every metric other than `http_reqs`, `http_req_duration` and `http_req_failed` is kept in `engine-metrics.ldjson` in the run's artifact directory. Each line is one second of one metric and tag set with `count`, `sum`, `min`, `max`, `last`, `nonzero` and a value histogram (`hist`). System tags such as `url` are dropped, web vital page names lose credentials, query and fragment, and values are redacted like other result text. The value of a tag named like a secret, such as `token`, `password`, `apiKey` or `authorization`, is masked. A run keeps 100 metric names, 200 series and 8 user tags of 128 characters; the rest is folded into an `__other__` series or dropped with one warning. MiniPerf pass/fail criteria cover request results only and reject a k6 metric name as an unsupported subject. Use [k6 thresholds](https://grafana.com/docs/k6/latest/using-k6/thresholds/) for those metrics.

**k6 version.** Set `k6Version: "2"` (or `"1"`) on an execution to require that major version. MiniPerf uses `modules.k6.path`, then `MINIPERF_K6_V2_PATH` (or `MINIPERF_K6_V1_PATH`), then the usual k6 lookup, and stops before traffic if the version found has another major. It does not download a different major for you.

**Script output files.** k6 writes `handleSummary` and similar files relative to its working directory, which is the project directory. Set `MINIPERF_SCRIPT_OUTPUT_DIR` to collect them elsewhere.

**Split a script schedule.** With `loadSource: script`, `loadSegment: 2/3` runs the second of three equal [k6 execution segments](https://grafana.com/docs/k6/latest/using-k6/k6-options/reference/#execution-segment), so three machines share one schedule. A segment with no VUs or iterations, for example the second of three workers for a one-VU script, succeeds with no requests and reports that in a diagnostic.

**Managed workers** (`MAXOPERF_RUN_ID` set) run the YAML load unless the execution says `loadSource: script`; a portable v2 script always gets the YAML `per-vu-iterations` scenario in place of its own. Load flags in `modules.k6.cmdline` stop the run before traffic starts. With `loadSource: script`, `concurrency` is the declared peak VUs of the whole run and `holdFor` its declared duration. Before launch MiniPerf reads the schedule with `k6 inspect`, refuses more VUs than `concurrency` or a schedule longer than `holdFor` plus 30 seconds of graceful stop, and runs exactly the inspected scenarios. It also refuses the `externally-controlled` executor, which never ends. `setupTimeout` and `teardownTimeout` are lowered to at most `holdFor` and never above k6's 60-second default, and `K6_SETUP_TIMEOUT` and `K6_TEARDOWN_TIMEOUT` stop the run. Every worker keeps the same `concurrency` and gets its own `loadSegment`. A `k6/browser` script needs `loadSource: script`, and the worker must set `MINIPERF_ALLOW_K6_BROWSER=1` after authorizing browser use. Browser launch settings such as `K6_BROWSER_EXECUTABLE_PATH` and `K6_BROWSER_ARGS` pass from the worker environment to k6.

For [weighted inspection](../site/guides/plan-workers.md#preview-weighted-worker-groups), MiniPerf divides the users of each execution among groups, then among their workers. For example, a group of two workers sharing seven k6 users at three iterations each gets budgets of 12 and 9 iterations. A timed script keeps the full schedule on each worker. Group weights apply only to offline planning.

### Preserve per-user API repetitions

Use `miniperf compile reviewed.yaml --executor k6 --portable --output load` for a deterministic HTTP journey. Keep `main.js` with `load.yaml`. The generated v2 script uses k6's `per-vu-iterations` executor. A fast user cannot consume another user's remaining iterations. A managed worker receives only its assigned users. For example, two workers sharing three users with two iterations each execute four and two iterations respectively.

Change the reviewed source and compile again to adjust concurrency or iterations. Conflicting schedule flags or environment variables stop the run. The older portable v1 script retains its original shared iteration budget. This change applies only to exports from HTTP journeys. Ordinary k6 scripts and YAML request lists retain their own scheduling rules.

### Include CSV input with a portable k6 script

The [book lookup](../examples/engines/load-lab/k6.yaml) puts `files: [items.csv]` on its k6 execution alongside `iterations`. Keep the script and CSV beside the YAML. The [script](../examples/engines/load-lab/k6.js) uses `open('./items.csv')` to read the declared file. Each virtual user starts its own row sequence and each worker has the entire dataset. Plan for duplicate rows across users and workers.

For a portable native script, set positive integer `concurrency`. Choose one schedule.

- **Counted.** Set positive integer `iterations`. Use `loadSource: yaml` or omit the key.
- **Timed.** Set `loadSource: yaml`, remove `iterations` and provide `holdFor`. An optional `rampUp` uses part of that time. In the [timed book lookup](../site/guides/pack-requests.md#package-a-timed-native-k6-script), four users with a 6s hold and a 2s ramp produce `--stage 2s:4 --stage 4s:4`.

Keep `loadSource: script` for local runs. Only native k6 scripts accept `files` in portable load projects. See [package review and remote target checks](../site/guides/pack-requests.md#package-csv-inputs-for-k6-and-jmeter).

### Count generated k6 requests

For a scenario with `requests`, each k6 iteration runs the entire list in order. With three virtual users and four configured iterations, the finite workload depends on the execution's load source.

| Generated k6 execution | Shared iterations | Requests with two URLs and no redirects | Portable |
| --- | ---: | ---: | --- |
| `load-source: yaml` | 12 | 24 | Yes |
| Omitted `load-source` | 4 | 8 | No |

Existing local generated workloads keep their global iteration budget. Check the multiplier before adding `load-source: yaml` for packaging. k6 shares the total across virtual users, so a faster user can complete more iterations than a slower one. Reserve `load-source: script` for a native script. Try the [loopback example and worker preview](../site/guides/pack-requests.md#package-generated-k6-requests).

For generated requests, `load-source: yaml` requires explicit positive integers for both counts. Remove `hold-for`, `ramp-up`, `throughput`, `steps`, `live-control` and `cohort-control`. Clear competing native schedules in `modules.k6.cmdline` and the environment, including `K6_VUS`, `K6_ITERATIONS`, `K6_DURATION` and `K6_CONFIG`, before retrying.

### Reuse one CSV row across generated k6 requests

Start `node examples/engines/load-lab/server.mjs` from the repository root. In another terminal, save `lookup.yaml` beside [items.csv](../examples/engines/load-lab/items.csv) and run `miniperf -n lookup.yaml` from that directory.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml # Use a fixed iteration budget.
    concurrency: 1
    iterations: 2
scenarios:
  books:
    defaultAddress: http://127.0.0.1:8787
    dataSources: [items.csv]
    requests:
      - /?q=${csv.item}
      - /?item=${csv.item} # Same row as the search above.
```

Check the server log for two requests with `atlas`, then two with `novel`. Generated k6 selects a row once per iteration across the worker’s users. The index wraps after the last row. To start locally with `novel`, set `dataOffset: 1` beside `dataSources`. Remove the offset before [packing the project](../site/guides/pack-requests.md#package-generated-k6-requests).

Use one adjacent public CSV with unique ASCII identifier headers. Keep the placeholder as a whole query value and let MiniPerf encode the raw cell. Leave live control and failed response body capture off. For example, the raw cell `C++` arrives as `?q=C%2B%2B` and `Maps & Trails` arrives as `?q=Maps%20%26%20Trails`.

## k6 HTTP metrics

A nonzero k6 exit fails the run after MiniPerf drains observations. Look for the native exit code and artifact directory in the error message. A failed HTTP response can still appear in a successful process. Set thresholds or failure criteria to enforce your policy.

Two HTTP 200 responses can still end in a failed run. For example, a threshold of `http_req_failed: ['rate<0']` is impossible to satisfy. MiniPerf exits with 1 and reports native k6 exit 99 for that threshold breach. Native exit 108 indicates a script abort. Check whether it happened in an iteration, during initialization, in setup or in teardown.

When the managed worker supports native exit reporting, check the failed worker’s details in MaxoPerf. With multiple workers, an iteration abort or threshold breach can yield a warning while other workers finish. An abort outside an iteration or in an unknown phase is fatal. Older workers may show only exit 1. Check the MiniPerf log for the native code.

The live reader uses each native HTTP duration point’s status and expected-response tag. For example, an explicitly accepted 418 contributes to both `rc418` and `succ`. A native error or an unexpected response contributes to `fail`. A missing verdict stays unavailable.

A nonempty scenario tag on a completed request establishes at least one active VU. Setup and teardown requests normally carry an empty scenario tag and have a floor of zero. The reader takes the greater of that floor and the first periodic `vus` measurement available from the same process and UTC second. Each controlled worker has its own single-VU process. The configured VU ceiling and the `vus_max` gauge describe capacity.

For CSV replay, retain the native header and the default Unix-second timestamp format. Each `http_reqs` point counts once. Duration values in milliseconds can contribute only to requests with the same timestamp and full set of tags. Missing or conflicting timings stay unavailable. The readers buffer recent seconds for correlation. Live criteria can use the request floor when a periodic observation has yet to arrive. Batch byte metrics do not identify individual HTTP requests.

### Replay native k6 JSON

Keep the `samples.jsonl` file from the k6 executor directory or use a point file created by k6 with `--out json=points.json`. Replay works offline without k6 or access to the original target. Save this configuration as `replay.yaml` beside `points.json`.

```yaml
execution:
  - executor: external-results-loader
    scenario: books
    dataFile: points.json  # One native Metric or Point object per line
    dataFormat: k6-json  # Optional when detecting the format by content
scenarios:
  books: {}  # Give imported measurements a stable scenario name.
reporting:
  - module: passfail
    criteria:
      - 'fail>0, continue as failed'  # Evaluate the imported transactions.
```

Run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`. Inspect the saved data with `miniperf inspect replayed --tier=transaction --plain`. A measured failure triggers exit 3 with this criterion. The native process exit and threshold verdict are absent from the point file. Replaying a run evaluates the criteria you supply now.

The reader accepts both `dataFormat` and `data-format`. Each `http_req_duration` point produces one transaction with millisecond timing. Matching `http_reqs` counters never add another sample. The live and offline readers use the same label, status, expected-response and VU rules. A standalone `checks` point cannot identify which request it checked. Response bodies are absent. Omit `errorsFile`.

The JSON and CSV readers exclude MiniPerf runtime bridge calls carrying both `name=__miniperf_runtime` and `miniperf_internal=runtime`. When k6 supplies an actual URL it must also identify a loopback host. k6 may replace the URL with the custom name. Avoid using both reserved tags together on your own requests.

For a growing file, set `tail: true` and allow enough `resultsTimeout` for the longest pause between writes. Replay buffers a split line and accepts a complete final object without a newline. A corrupt final object fails the import. Keep records below the 8 MiB input buffer limit. The correlation window holds up to 200,000 duration points or 64 MiB of request records. A summary export, a JSON array or a stream without HTTP duration points cannot supply this report.

## Replay a completed native report

Use `external-results-loader` to evaluate saved measurements offline. It runs no native tool and sends no requests to the original target. The new verdict reflects your MiniPerf criteria. The original process exit code cannot be inferred from the samples.

For a local example, save this single Locust listener record as `samples.jsonl` in an empty directory.

```json
{"kind":"request","label":"Checkout","timestampMs":1710000000000,"elapsedMs":40,"outcome":"passed","code":"200","message":"","status":200}
```

Save `replay.yaml` beside it.

<!-- file: replay.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl  # One finished file relative to the project directory
    dataFormat: locust-requests  # The filename alone cannot identify the reader
```

```bash
miniperf -n -o settings.artifactsDir=replayed replay.yaml &&
miniperf inspect replayed --tier=request --plain &&
miniperf project report replayed --output report.json
```

Expect one passed request taking 40 ms and zero transactions. Check the count on the tier shown below. Exit 0 alone cannot confirm that a criterion had measurements to evaluate.

| Explicit `dataFormat` | Completed input | `inspect` tier |
| --- | --- | --- |
| `gatling-binary` | Gatling 3.13 and 3.14 binary `simulation.log` with request records. The KO message selects assertion failure for a failed check, otherwise error. A check renamed with `.name(...)` counts as an error. | `request` |
| `grinder-log` | One worker’s CSV `-data.log` with `Test`, `Start time (ms since Epoch)`, `Test time` and `Errors`. Labels use the test number. | `transaction` |
| `locust-requests` | MiniPerf’s local Locust listener `samples.jsonl`. Exchange records add no samples. Worker summaries lack individual timings. | `request` |
| `tsung-log` | HTTP protocol `.dump` with 13 semicolon-separated fields per newline-terminated record. Interval statistics in `tsung.log` lack these records. | `request` |
| `vegeta-json` | One result per line from `vegeta encode -to=json`. MiniPerf converts latency from nanoseconds to milliseconds. | `request` |
| `junit-xml` | JUnit XML with `timestamp` on each case or its enclosing suite. Case `time` is in seconds. | `transaction` |
| `playwright-json` | Playwright Test JSON reporter output. Only the last result of each test supplies `startTime`, status and any recorded steps. | `transaction`, also `step` when present |
| `testng-tsv` | A saved `testng-results.tsv` from MiniPerf’s TestNG listener, including Selenium with `runner: testng`. Preserve the final `complete` line. | `transaction` |
| `trx` | .NET TRX XML with flat `UnitTestResult` entries under `TestRun/Results`, including `testName`, `outcome` and `startTime`. | `transaction` |
| `apiritif-ldjson` | Generated Apiritif `iterations.ldjson` | `transaction` |
| `dotnet-ndjson` | NUnit or xUnit `case-events.ndjson`. The file omits framework identity. | `transaction` |
| `mocha-json` | Mocha JSON reporter using the suite start clock | `transaction` |
| `mocha-isolated-json` | One isolated Mocha case with its own clock | `transaction` |
| `molotov-json` | Molotov hook output with separate request and transaction records | `transaction`, `request` |
| `newman-json` | Newman JSON reporter with run start or a matching request receipt | `transaction` |
| `robot-xml` | Robot Framework XML. Set `TZ` to the source zone for local times. | `transaction`, `step` |
| `selenium-ldjson` | Captured MiniPerf Selenium `transactions.ldjson` | `transaction` |
| `siege-csv` | Siege verbose CSV captured in UTC | `transaction` |

Discover installed formats using `miniperf inspect --formats --json`, the SDK function `replayFormats()` or the `replayFormats` field of `miniperf://capabilities`. Use `--plain` for terminal output. Choose `dataFormat` from the exact list for your installed version. An explicit format must match the input.

When the artifacts directory differs from the project directory, each completed listener run saves `testng-*/testng-results.tsv` with empty message and trace fields. The original diagnostic file is temporary. Each row has eight tab-separated fields in order — status, start time in epoch milliseconds, elapsed milliseconds, method, fully qualified method, assertion flag, message and stack trace. Method names, message and trace use Base64-encoded UTF-8. Preserve empty trailing fields. See [Replay a saved TestNG report](../site/guides/import-results.md#replay-a-saved-testng-report).

JUnit, Playwright and TRX require ISO 8601 timestamps with a time zone. Skipped cases contribute no transaction. A case, its transaction and each step count separately toward the file limit.

<!-- report inventory -->
### Find the report for your executor

Check the report content as well as the filename. Functional and remote adapters often use temporary files. Save a copy at the producer before cleanup or generate an independent report. A listed reader can recover only what the file records.

Run `miniperf inspect --formats --json` and look under `producers` for the same mapping and compatible module class names. SDK and MCP clients can read `replayFormats().producers` and `miniperf://capabilities` respectively.

| Executor or source | Report or input | Choose a matching `dataFormat` | What to check |
| --- | --- | --- | --- |
| `ab` | `samples.tsv` | `ab-tsv` | GNUplot timings omit HTTP outcomes. |
| `apiritif` | `iterations.ldjson`, `junit.xml` | `apiritif-ldjson`, `junit-xml` | Use the iteration stream for generated tests. Wrapper XML loses iteration detail. |
| `external` | `stdout.log`, `stderr.log`, `capture.ndjson` | `miniperf-capture` | Have the command write a capture file, or use a report in a known format. Exit status cannot establish per-request outcomes. |
| `external-results-loader` | `manifest JSON`, `functional LDJSON` | `manifest-v1`, `functional-ldjson` | Input formats. A manifest combines completed worker reports. |
| `gatling` | `simulation.log` | `gatling-text`, `gatling-binary` | Use text for 3.3–3.12 and binary for 3.13–3.14. Use matching host byte order for binary UTF-16. Text replay preserves 3.10 requests without assuming connection times. Group summaries are not additional requests. |
| `grinder` | `*-data.log` | `grinder-log` | Without sibling label logs, names fall back to Test N. |
| `jmeter` | `samples.jtl` | `jmeter-csv`, `jmeter-xml` | Check the content. Missing assertion evidence can leave CSV failures unclassified. |
| `journey` | `maxoperf-kpis.ldjson`, `maxoperf-errors.ldjson`, `capture.ndjson`, `report.json` | `miniperf-ldjson`, `miniperf-capture`, `miniperf-report` | Host aggregates, a capture file for raw SDK and stream-only observations, or a portable report exported from an earlier run (labels stay digests). Use errorsFile for the error stream. AI traces are separate. |
| `junit` | `*.xml` | `junit-xml` | Use a nonempty engine report with zoned timestamps. |
| `k6` | `samples.jsonl`, `<worker>.jsonl`, `k6 CSV` | `k6-json`, `k6-csv` | Use one worker per point stream. CSV needs the native header and Unix seconds. |
| `locust` | `samples.jsonl` | `locust-requests`, `locust-workers` | Choose request records or completed master deltas. Master statistics have no individual latency distribution. |
| `mocha` | `native.json` | `mocha-json`, `mocha-isolated-json` | Use suite or isolated case JSON for single runs. Scheduled passes publish case events without a retained native JSON file. |
| `molotov` | `samples.jsonl` | `molotov-json` | Request and transaction records. Exchange evidence stays local. |
| `monitoring` | `monitor signals` | No direct reader | Monitoring observations are separate from request samples. |
| `newman` | `native.json` | `newman-json` | Stock reports use the run epoch when per-request receipts are absent. |
| `nunit` | `results.trx`, `case-events.ndjson`, `TestResult.xml` | `trx`, `dotnet-ndjson`, `nunit-xml`, `miniperf-capture` | Use flat TRX, native host events or NUnit 3 XML with zoned start times. Capture files carry stream-only observations. |
| `phantom` | `phout` | `phantom-phout` | Replay only. Supply phantomFullLog for matching HTTP evidence. |
| `playwright` | `playwright.json` | `playwright-json` | Final attempt per test. Attachments are not reopened. |
| `pytest` | `junit.xml` | `junit-xml` | Cases or enclosing suites need timestamps with a time zone. |
| `remote-jmeter` | `kpi.jtl` | `jmeter-csv`, `jmeter-xml` | Save a copy before bridge cleanup. Select by content. |
| `remote-junit` | `TEST-junit-jupiter.xml` | `junit-xml` | The live bridge selects Jupiter only. |
| `remote-playwright` | `report.json`, `cases.ndjson` | `playwright-json`, `remote-playwright` | Choose the final JSON alone or the paired journal with the original step reporting options. |
| `remote-pytest` | `report.xml`, `cases.ndjson` | `junit-xml`, `remote-pytest` | Choose the XML alone or the paired journal and report. Only remote-pytest records peak concurrency. |
| `remote-selenium` | `report.xml`, `cases.ndjson` | `junit-xml`, `remote-selenium` | Choose the XML alone or the paired journal and report. Only remote-pytest records peak concurrency. |
| `robot` | `output.xml` | `robot-xml` | Set TZ for unzoned times. Reused output paths can retain only the last iteration. |
| `sdk` | `maxoperf-kpis.ldjson`, `maxoperf-errors.ldjson`, `capture.ndjson`, `report.json` | `miniperf-ldjson`, `miniperf-capture`, `miniperf-report` | Host aggregates, a capture file for raw SDK and stream-only observations, or a portable report exported from an earlier run (labels stay digests). Use errorsFile for the error stream. AI traces are separate. |
| `selenium` | `transactions.ldjson`, `junit.xml`, `testng-results.tsv` | `selenium-ldjson`, `junit-xml`, `testng-tsv` | Choose the generated journey, Python or TestNG report respectively. |
| `siege` | `stdout.log` | `siege-csv` | Timestamped verbose CSV. Times without a zone use UTC. |
| `testng` | `testng/junitreports/*.xml`, `testng-results.tsv` | `junit-xml`, `testng-tsv` | The MiniPerf listener writes eight tab-separated fields and a final complete marker. |
| `tsung` | `*.dump` | `tsung-log` | Use a nonempty 13-field HTTP protocol dump. |
| `vegeta` | `results.gob`, `<index>.gob` | `vegeta-json` | Convert retained Gob with vegeta encode -to=json before replay. |
| `wdio` | `*.xml` | `junit-xml` | Replay each JUnit reporter file separately. Cross-file assertion attempts are unavailable. |
| `xunit` | `results.trx`, `case-events.ndjson`, `xunit.xml` | `trx`, `dotnet-ndjson`, `xunit-xml`, `miniperf-capture` | Use flat TRX, native host events or xUnit v2 XML with a zoned assembly time. Cases share their assembly start. Capture files carry stream-only observations. |

<!-- end report inventory -->

### Replay completed remote cases

Choose the paired reader when you saved the worker's `cases.ndjson` journal and its final report together. Set `dataFile` to the journal. Use `dataFormat: remote-pytest` or `remote-selenium` for a sibling `report.xml`, or `remote-playwright` for `report.json`. With Playwright, repeat the original `reportGranularity` and `reportExcludePrefix` settings. If you have only the final report, choose its standalone format in the table above.

The loader checks both regular files for changes and rejects links. Each newline-terminated journal record represents one attempt. MiniPerf matches repeated occurrences individually, keeps the journal clock and adds cases present only in the final report. Unzoned pytest suite times can confirm journal entries but cannot supply a missing clock. A mismatch fails the whole import before any sample reaches the aggregator. Only remote pytest journals with recorded concurrency contribute worker peaks.

Use the package root for programmatic replay. Both inputs are Buffers, copied before the reader yields. The pair is limited to 16 MiB, each journal line to 1 MiB and the result to 100,000 events. The reader runs offline.

```js
import { readFile } from 'node:fs/promises';
import { readRemoteCases } from '@maxoperf/miniperf';

const events = await readRemoteCases(
  'remote-pytest',
  await readFile('native/cases.ndjson'),
  await readFile('native/report.xml'),
  { scenarioId: 'shop', signal: AbortSignal.timeout(5000) },
);
console.log(events.filter(event => event.kind === 'functional-case').length);
```

### How snapshot replay works

For these snapshot readers, specify `dataFormat` and one nonempty regular `dataFile` up to 16 MiB. Wait for the writer to finish. Omit `tail: true`, `dataFilePattern`, `errorsFile` and `phantomFullLog`. The loader checks for truncation and changes during the read, closes the file and validates the entire snapshot before emitting anything. The import fails if the final record is malformed or the snapshot yields fewer than 1 or more than 100,000 events.

Replay uses the same bytes even if the file is replaced. Each check emits at most 256 events under `external-results-loader` with the configured scenario identity. Pause and resume preserve the position. Pacing delays each event and cancellation can interrupt the wait. Shutdown releases the iterator.

### Merge completed worker reports

Set `dataFormat: manifest-v1` and point `dataFile` at a project-relative JSON index with `version: 1`. Give each of the 1–64 entries in `shards` a unique `worker` ID. Set `format` per worker or inherit the index default. Choose exactly one source per worker, relative to the index directory.

| Source in the JSON entry | Read order |
| --- | --- |
| `"file": "report.csv"` | One complete report |
| `"files": ["part-1.csv", "part-2.csv"]` | Segments in the listed order |
| `"pattern": "nested/part-*.csv"` | Matches in ASCII lexical order. Pad numbers so `part-02.csv` precedes `part-10.csv`. |

MiniPerf joins each worker’s raw bytes before parsing, even if a split falls inside a record. It adds no separators and removes no duplicates. Include the CSV header only once. Give independently generated reports separate worker IDs.

Use `*` only in the filename. Patterns match visible names containing only `[A-Za-z0-9._-]`. MiniPerf scans at most 4,096 entries per directory. The index may be up to 256 KiB. Across all workers, use at most 256 segments. A manifest may total 10,000,000 events: MiniPerf keeps up to 100,000 in memory, spills sorted runs to a private owner-only temporary directory and merges them, then deletes the directory. Runs go under `MINIPERF_SPILL_DIR` when set, otherwise under `<project>/.miniperf/tmp` (created owner-only on disk, never the memory-backed `/tmp` unless there is no project directory). Aggregate readers (`locust-workers`, `miniperf-report`, `miniperf-ldjson`) cannot spill and stay at 100,000. Set `MINIPERF_MANIFEST_MEMORY_EVENTS` and `MINIPERF_MANIFEST_MAX_EVENTS` to lower either bound.

The formats in `replayFormats().manifest.streaming.formats` share 4 GiB of input. The loader reads one worker at a time in 64 KiB blocks. Each non-XML record including its line ending must fit in 16 MiB. JMeter XML uses the incremental XML reader’s own field and nesting limits. The other formats share 16 MiB of input, including required sibling reports.

The loader retains normalized events for sorting and validates all sources before publishing. Streamed events can total up to 64 MiB measured as UTF-8 JSON. Process memory also includes object overhead, snapshots and parser state. Cancellation is cooperative between reads and deliveries. The loader waits for each consumer call to settle before sending the next event and delivers at most 256 per check.

Choose `format` from `replayFormats().manifest.formats`. The snapshot formats above, including `testng-tsv`, work alongside `jmeter-csv`, `jmeter-xml`, `k6-json`, `k6-csv`, `ab-tsv`, `gatling-text` and `functional-ldjson`. See [how to combine JMeter and k6](../site/guides/import-results.md#combine-jmeter-csv-and-k6-json). Add `phantom-phout` for transactions without full-log evidence. For `remote-pytest`, `remote-selenium` or `remote-playwright`, set `file` to the worker’s `cases.ndjson`. Its sibling final report counts as a second segment. Both files undergo the same path, size and change checks as every other input. Omit scenario-level `dataFilePattern`, optional sidecars, `tail` and nested manifests.

Use a separate manifest for the formats in `manifest.aggregateFormats`. Combine `locust-workers` master deltas and timed `miniperf-ldjson` populations only when they cover independent work. Every worker must contribute KPI rows. Include its error rows in the same stream or append the matching nonempty error file with `files`. Use whole-second clock offsets, such as `offsetMs: -1000`. MiniPerf shifts the bucket and its concurrency readings together and preserves the source executor and scenario. It retains recorded runner IDs, using the worker ID for unpartitioned rows. A runner must belong to one worker. Conflicting run IDs or rows stop the import before publication. Use single-file replay for timing-unavailable markers with their required sidecar.

MiniPerf adds each optional `offsetMs` to the recorded clock before merging. Ties follow manifest order and then file order. Each event carries `workerId` and retains any original reader ID as `nativeWorkerId`. Saved totals combine workers by scenario, label and sample tier. Inspect requests and transactions separately when mixing formats. A copied file under a different worker counts again.

### Review before sharing

The readers redact recognized sensitive patterns, but labels, URL paths, failure text and stack traces can still reveal private data. Review the source and local artifacts before sharing. Replay cannot recover HTTP evidence from these snapshots. It ignores Locust exchange bodies and Vegeta headers and bodies, and never opens Playwright attachment paths.

The final command writes a local [external report](../site/guides/exchange.md#prepare-a-report-without-sending-test-traffic) without uploading it. The SDK equivalent is `await externalReport(directory)`. Imported reports carry `schemaVersion: 2`, `executor: external-results-loader`, `provenance: external` and `trusted: false`. Per-second buckets preserve the measured tiers. Label hashes remain linkable across reports even though raw messages and bodies are omitted. Missing timings, unclassified failures or inconsistent totals can block export. Use `miniperf inspect` on the saved directory to investigate.

## Export a portable JMeter API project

Start with `reviewed.yaml`, a resolved HTTP journey with explicit statuses and no runtime AI assertions. To create one workload for MiniPerf, use a fresh output directory.

```sh
miniperf compile reviewed.yaml --executor jmeter --portable --output load-jmeter
miniperf project pack load-jmeter/load.yaml --json
```

The SDK equivalent is `compilePortableJmeter(yaml)` from `@maxoperf/miniperf`. Its `files` mapping contains only `load.yaml`. Each assigned worker generates its JMX locally and stages the pinned correlation helper when needed. For example, `extract: {order: '$.orders[0].id'}` saves the first order ID for a later same-origin `query: {ref: '${order}'}`. See [indexed extraction and approval](../site/guides/correlation.md#correlate-a-string-inside-a-json-array).

For direct JMeter use, omit `--portable` to generate `main.jmx` and any required companions. For managed execution, use the portable `load.yaml` in [project exchange](../site/guides/exchange.md#exchange-projects-with-maxoperf). Confirm the target is reachable and authorized, verify deployment and worker compatibility, then [register and review the exact revision](../site/guides/launch.md#register-and-launch-a-managed-revision) before launching. Compilation and local package review start no cloud work.

## Export a portable Locust API project

Reuse the same deterministic `reviewed.yaml` as for JMeter. The SDK equivalent is `compilePortableLocust(yaml)` from `@maxoperf/miniperf`.

```sh
miniperf compile reviewed.yaml --executor locust --portable --output load-locust
miniperf project pack load-locust/load.yaml --json
```

The only file to transfer is `load.yaml`. A compatible worker generates the Python script, request data and correlation helper locally. Use `miniperf -n load-locust/load.yaml` for local execution after reviewing the target. For a direct `locustfile.py` export, omit `--portable`.

Each user repeats the entire sequence, including indexed extraction and same-origin query reuse. Two users × three iterations × two requests budgets 12 requests. A standard Locust `requests` list with the same counts budgets six individual requests. Keep the portable schedule fixed without overrides. Edit the reviewed source and recompile to change the load. Check worker compatibility before [project exchange](../site/guides/exchange.md#exchange-projects-with-maxoperf).

Check the request counts with `miniperf inspect ARTIFACT_DIRECTORY --tier=request`. A status mismatch or failed extraction ends the current visit. The failed assertion retains the HTTP response code. With failed-exchange capture enabled, portable Locust omits the query string from the recorded URL to keep extracted IDs out of that field. Response bodies may still contain IDs. Review the evidence before sharing it.

## Run a generated Gatling request list

For a flat list of HTTP requests, choose `executor: gatling`, `loadSource: yaml` and fixed positive `concurrency` and `iterations`. Each user repeats the entire list. An optional adjacent public CSV supplies one row per iteration. See the [local example](gatling-generated.md#run-a-portable-request-list) and [cloud readiness checks](../site/guides/pack-requests.md#package-generated-gatling-requests). For deterministic API `steps` with extraction, use the export below.

## Export a portable Gatling API project

Use the same deterministic HTTP source as for JMeter and Locust. The SDK equivalent is `compilePortableGatling(yaml)` from `@maxoperf/miniperf`.

```sh
miniperf compile reviewed.yaml --executor gatling --portable --output load-gatling
miniperf project pack load-gatling/load.yaml --json
```

The single `load.yaml` preserves resolved request steps, indexed JSON extraction and same-origin query reuse. Each user repeats the entire sequence. Use fixed user and iteration counts without overrides. Change the source and regenerate the file to adjust the schedule.

For local execution, point `MINIPERF_GATLING_PATH` at a trusted, bootstrapped Maven executable, `MINIPERF_GATLING_MAVEN_REPOSITORY` at the populated offline repository and `MINIPERF_GATLING_JAVA_HOME` at a full JDK. Use absolute paths. See [Gatling setup](gatling-generated.md). Review the target, then run `miniperf -n load-gatling/load.yaml`. MiniPerf generates Java locally. Portable Gatling reports request outcomes without failed-exchange bodies. Omit `--portable` for direct Java export. Local packaging does not verify managed execution support.

## Run a plan on JMeter servers

Use `distributed` with an existing group of JMeter servers. Each server runs the whole plan. With two servers, one thread and one iteration, the target should receive two requests.

```yaml
modules:
  jmeter:
    properties:
      plan.id: default
execution:
  - executor: jmeter
    scenario: orders
    distributed: [east.example:1099, west.example:1099]
    concurrency: 1
    iterations: 1
scenarios:
  orders:
    properties:
      plan.id: checkout
    requests:
      - url: https://shop.example/orders
        headers:
          X-Plan: '${__P(plan.id,missing)}'
```

Replace the example hosts and target with authorized endpoints. Use a DNS name or IPv4 address with an optional registry port (default 1099). Configure RMI connectivity, callback addresses and TLS trust on the controller and each server. Install matching JMeter versions, plugins and data files on every server. MiniPerf can also send an existing plan using `script: orders.jmx` in place of `requests`.

Scenario properties override module properties. Both servers receive `checkout` in this example. Use strings or booleans and keep credentials out of these files and artifacts. Configure RMI settings separately in JMeter. An unavailable registry fails startup. Omit `distributed` to run locally.

MiniPerf reads concurrency by host and thread group. Enabling `settings.captureErrorBodies` collects XML and transfers response data to the controller, which increases network usage. Local live control, feedback pacing and the local JMX ramp controller require local execution. This option connects directly to JMeter servers. For managed placement, use MaxoPerf.

## MQTT with JMeter

A generated JMeter scenario can select `protocol: mqtt`. Its first MQTT sampler downloads the checksum-pinned XMeter 2.0.2 plugin into the normal tool cache during plan preparation. A prewarmed cache also works with `modules.jmeter.downloads-disabled: true`. An authored JMX can select the same plugin with `modules.jmeter.plugins: [mqtt-xmeter=2.0.2]`.

```yaml
execution:
  - executor: jmeter
    scenario: messages
scenarios:
  messages:
    protocol: mqtt
    requests:
      - {cmd: connect, addr: 127.0.0.1}
      - {cmd: publish, topic: readings, message: sample}
      - {cmd: subscribe, topic: commands, time: 2s, min-count: 1}
      - {cmd: disconnect}
```

The generated connection uses MQTT 3.1 over TCP port 1883 and a clean session. Publish and subscribe use QoS 0. Published payloads include the plugin’s timestamp prefix and are sent with retain disabled. A subscriber needs a retained broker message or a concurrent publisher. The generator truncates `time` to whole seconds before emitting the receive window in milliseconds. Each command defaults to its command name as the sample label. A positive integer `min-count` fails the subscriber result when its native received count is below the requested minimum.

A command supplies one transaction and its native elapsed time. The plugin can report zero elapsed milliseconds for a timed subscription. The native result code 200 can accompany a failed message-count check. The live reader uses the authored minimum and the native result message to recognize that check. Raw JTL preserves the plugin’s original verdict, timing and code. MQTT messages have no HTTP request or response body fields. [XMeter plugin](https://github.com/emqx/mqtt-jmeter)

### JMeter terminal sessions

Use the installed MiniPerf CLI and Java to run a local RTE session. MiniPerf stages the SHA-256 verified bzm-rte 3.3.1 sampler and its four dependencies. Register the RTE handler explicitly even when the plugin is cached.

For a synthetic VT420 session, start this loopback server in one terminal. It displays `READY` and answers ENTER with `ACCEPTED`.

```sh
node -e "require('node:net').createServer(s => {
  s.write('READY\r\n')
  s.on('data', b => { if (b.includes(13)) s.write('ACCEPTED\r\n') })
}).listen(2323, '127.0.0.1')"
```

Save this as `terminal.yaml`.

<!-- file: terminal.yaml -->
```yaml
modules:
  jmeter:
    protocolHandlers: {rte: rte} # Required for generated terminal requests.
execution:
  - executor: jmeter
    scenario: terminal
    concurrency: 1
    iterations: 1
scenarios:
  terminal:
    protocol: rte
    rteServer: 127.0.0.1:2323
    rteProtocol: VT420
    rteConfig:
      ssl: NONE # Explicit plaintext for this loopback fixture only.
      terminalType: VT420-7
      connectionTimeout: 4s
    requests:
      - label: Open
        rteAction: CONNECT
        waitFor: {text: {regex: READY, timeout: 2s}}
      - label: Enter
        rteAction: SEND_INPUT
        attentionKey: ENTER # Omit fields when sending only ENTER.
        waitFor: {text: {regex: ACCEPTED, timeout: 2s}}
      - {label: Close, rteAction: DISCONNECT}
```

Run in a second terminal and check for three successful samples, one per action.

```sh
miniperf -n -o settings.artifactsDir=terminal-out terminal.yaml
miniperf inspect terminal-out --plain
```

To test a timeout, change `ACCEPTED` to `ABSENT` in the YAML and use a new output directory. Look for a failed Enter sample. Stop the server with Ctrl+C.

For TN3270 and TN5250, use a matching local emulator. The simple server above handles VT420 only. These are the synthetic profiles in the MiniPerf source checkout.

| `rteProtocol` | `rteConfig.terminalType` | Fixture under `test/fixtures/` |
| --- | --- | --- |
| `VT420` | `VT420-7` | `jmeter-rte.mjs` |
| `TN3270` | `IBM-3278-M2` | `tn3270.mjs` |
| `TN5250` | `IBM-3179-2` | `tn5250.mjs` |

From the checkout root, start one fixture in place of the simple server. For TN5250, change the filename to `tn5250.mjs`.

```sh
node --input-type=module -e "import {terminalFixture} from './test/fixtures/tn3270.mjs'
const server = await terminalFixture()
console.log('127.0.0.1:' + server.port)"
```

Copy the printed address to `rteServer`, set both profile values from the table and rerun with a fresh output directory. Both fixtures support the same `READY` and `ACCEPTED` checks. Stop each fixture with Ctrl+C. These checks cover synthetic screens on loopback. For another endpoint, verify its transport and terminal model and adapt the waits to its actual screens. Always specify `ssl`. Keep credentials out of terminal logs.

The equivalent kebab-case keys such as `rte-config`, `terminal-type` and `attention-key` remain valid. Pick one spelling per key. Existing `fields: []` works for ENTER. For an offline installation check, use a separate local file with `modules.jmeter.plugins: [bzm-rte=3.3.1]` and select `jmeter` in the install-checker service to verify all five cached files.

**Review a portable session.** Restore the `ACCEPTED` wait and keep the handler registration exactly as shown. Run the first command and substitute its full revision digest for `REVISION` in the next two. Use a fresh output filename.

```sh
miniperf project pack terminal.yaml --json
miniperf project pack terminal.yaml --revision REVISION --output terminal.json
miniperf project inspect terminal.json --revision REVISION --frozen --workers 1 --json
```

Look for `plan.jmeterRte: true`, one user and one iteration. These commands do not connect to the terminal. The archive contains the YAML. The local server and plugin files stay outside it. Before [managed registration](../site/guides/pack-requests.md#package-a-jmeter-terminal-session), select an authorized destination reachable by the worker, check the transport and repeat the review. Disable failed-exchange capture.

### Selenium flow markers

For a generated Chrome journey, set `generateFlowMarkers: true` in the scenario or in `modules.selenium`. A scenario setting overrides the module setting. Each executed transaction sends a start and stop WebDriver marker. Native Apiritif action handlers registered in that worker thread receive the same session and lifecycle, including the test-data iteration when one is present.

With markers enabled, when `skipOnFailure: true` stops a journey, each remaining transaction sends a start and a skipped stop to the registered action handlers. The browser receives no command for those transactions. They contribute zero hits, errors and latency observations. An error in one handler while reporting a skipped case leaves the remaining handlers active.

This example enables markers for all generated Chrome scenarios and stops checkout after its first failure.

```yaml
modules:
  selenium:
    headless: true
    generateFlowMarkers: true
execution:
  - executor: selenium
    scenario: checkout
scenarios:
  checkout:
    skipOnFailure: true
    requests:
      - label: Open cart
        url: https://example.com/
        actions: ["assertTitle(Example Domain)"]
      - label: Review
        url: https://example.com/review
```

You can also write `generate-flow-markers`, `skip-on-failure`, `chrome-binary`, `driver-path` and `no-sandbox`. Choose one spelling per option in each mapping. Leave browser sandboxing enabled unless your environment requires a specific override.

### Selenium test data publication

Generated Selenium journeys can publish and un-publish test data at the HTTP(S) endpoint in `settings.masterPublishUrl`. The spellings `master-publish-url` and `master_publish_url` also work. Use the structured action with a literal helper call.

```yaml
actions:
  - type: rawCode
    param: "do_testdata_orchestration('publish', 'accounts', 'checkout', True)"
  - type: rawCode
    param: "do_testdata_orchestration('un-publish', 'accounts', 'checkout')"
```

Each publish creates a session UUID. Un-publish uses the most recent session for the same entity and target in that journey. The target defaults to the empty string and is then omitted from the POST. The optional fourth argument requests the browser thread’s current data row, including zero. A standalone generated journey starts at iteration zero. A missing endpoint, an unpaired un-publish, a transport error or an HTTP error fails the transaction. Supply any signed endpoint through the run configuration. Only literal strings and booleans are accepted in this helper call.

### Selenium CSV data sources

For generated Selenium journeys, `dataSources` accepts local CSV filenames and mappings. A mapping accepts `path`, `delimiter`, `variableNames`, `encoding`, `quoted` and `loop`. A header supplies names by default. Setting `variable-names: 'id,name'` makes the first record data. Later sources override same-named fields from earlier sources and the scenario's initial variables.

```yaml
execution:
  - executor: selenium
    scenario: checkout
    concurrency: 2
    iterations: 3
scenarios:
  checkout:
    data-sources:
      - path: accounts.csv
        delimiter: ','
        loop: false
    requests:
      - label: Account
        url: 'http://127.0.0.1:8080/accounts/${id}'
```

With two workers, the first reads records 0, 2 and 4 and the second reads records 1, 3 and 5. Each worker stops before opening its next browser when any finite source runs out. Each executed row gets a fresh browser journey. Markers and publication use the worker's zero-based iteration, so both first journeys have iteration 0. Load mode loops by default. Functional mode stops on exhaustion by default.

Use `tab` or `\t` for a tab delimiter. Automatic delimiter detection covers comma, semicolon and tab. Explicitly configure other single-character separators and the encoding for legacy files. The reader accepts UTF-8 by default and BOM-identified UTF-16. Write `quoted: true` for quoted data with unquoted column names. Files must be regular local files of at most 16 MiB each, with unique names and a consistent column count. Feeder scheduling supports fixed concurrency and iteration counts.

A missing CSV fails native setup once for each scheduled worker iteration, before Chrome opens. In load mode these are failed transaction samples. With the default reporting policy the run exits 0. A triggered `fail>0` criterion exits 3. In functional mode the same setup errors appear as failed functional cases and contribute zero performance samples.

If a source has a header and zero data records, the run opens no browser. An initially exhausted source produces zero observations.

Generated Chrome journeys can read a reserved `${MAXOPERF_RUNTIME__NAME}` from the worker environment in action text or a scenario variable. A missing name fails execution. The worker withholds failed HTTP exchange details for journeys that reference these values.

In structured browser actions, `scriptEval`, `assertEval` and `storeEval` preserve an authored expression and encode its substituted data. `editContent` preserves literal markup and inserts substituted values as text. `openWindow` opens an HTTP(S) URL and selects the new window. These actions require a locally trusted journey and are unavailable with a managed assertion host. The `maxoperfVar` operations `storeUrl` and `reset` read the current URL (or a named query parameter) and restore iteration-start variables named in `maxoperf-start-variable-names`. A reset removes newly assigned variables and preserves dataset variables.

### Reuse a browser value in generated Selenium

The classic Selenium executor uses structured actions. This fragment assumes a test page containing a checkout link. The locator list tries the ID first and the CSS selector second. Replace the URL with a test site you control.

```yaml
execution:
  - executor: selenium
    scenario: shop
scenarios:
  shop:
    maxoperfAutoWait: 2  # Seconds to wait for readiness before an interaction.
    requests:
      - label: Open checkout
        url: https://shop.example/cart
        actions:
          - type: maxoperfVar
            value: null  # The operation and output name belong in param.
            param:
              op: storeAttribute
              attribute: href
              variable: checkoutUrl
              locators: [{id: checkout}, {css: 'a.checkout'}]
          - type: go
            param: '${checkoutUrl}'  # Reuse the value in this iteration.
```

| Operation | Fields in `param` alongside `op` |
| --- | --- |
| `storeStorage` | `area` (`local` or `session`), `key`, `variable` |
| `storeCookie` | `cookie`, `variable` |
| `setCookie` | `cookie`, `value` |
| `storeAttribute` | `locators`, `attribute`, `variable` |

These operations and `maxoperfSensitiveVariables` enable conservative masking of substituted label values, suppress detailed failure text and disable browser network body capture. Keep credentials out of URLs. Automatic waits also retry read-only title, text and value checks. A dispatched click runs once. Locator fallback resolves a missing element. A mismatched assertion on an element already found fails on that element.

## Diagnose a failed functional test process

Check the native exit status and the test report together. A lost test process can exit before it writes a report. MiniPerf keeps separate `STDOUT` and `STDERR` excerpts in the process error so verbose progress logs cannot hide the error channel. Nonempty channels share an 8,192-character budget. Each can use up to 4,096 characters plus any unused space from the other. The runner marks shortened excerpts with `[truncated]`.

Scheduled .NET runs reserve stdout for native worker acknowledgements. Inspect stderr and the [case event file](dotnet-load.md) for those runs. Sensitive adapters can suppress output entirely. Review diagnostic text before sharing it with an agent or including it in a ticket.

## Import saved results

`miniperf import <file-or-directory> --format <name> [--format-version <n>] [--output <dir>] [--report <file>] [--plain|--json]` reads saved results with a named reader and records them as a run you can open with `inspect`.
`--format-version` picks a supported reader revision and refuses the rest. An imported run keeps the verdict of its source run beside its own, and the exit code follows the import's own criteria.
`--report` writes a portable report that the `miniperf-report` reader imports again with equal outcomes. In a terminal the import opens the inspect screen.
