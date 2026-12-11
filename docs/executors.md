# Choose an executor

Set `execution[].executor` to the name in the first column. Use `scenario` to name a scenario or supply it inline. The registered adapters share the CLI, terminal and reporting pipeline. The native tool determines which observations are available. The following workloads have run on Linux.

| Executor | Tested workload | Source of measurements |
| --- | --- | --- |
| `jmeter` | Generated HTTP flows and existing JMX, including assertions, loops, includes and variables | CSV or XML JTL. A successful HTTP status can accompany a failed assertion. XML can supply the failed exchange. |
| `k6` | Generated HTTP and native JavaScript | Native HTTP duration points and tags. Script thresholds retain their own verdict. Generated HTTP can capture failed exchanges. |
| `gatling` | A Java simulation in a Maven project or [generated HTTP requests](gatling-generated.md) | The binary simulation log supplies measured labels and durations. Generated checks distinguish native HTTP failures and explicit assertion failures. A generic KO can lack the failure class. |
| `locust` | Python locustfile making requests to a loopback service | The request listener records individual requests, duration and native verdict. |
| `molotov` | Python scenario with multiple requests and processes | Worker events separate HTTP requests from scenario exceptions. |
| `ab` | Fixed HTTP GET, including concurrent and keep-alive requests | A [pinned ApacheBench build](../examples/apachebench/README.md) records each response status with its native timing and can capture failed exchanges. Stock GNUplot timings are sorted by duration. A single fixed-count plaintext HTTP request has an attributable status. A fixed plaintext run without keepalive can also classify a uniformly passing or failing population when the report proves complete, equal positive body lengths and contains every timing. Mixed outcomes, empty bodies, variable lengths, duration-based runs and HTTPS lack that proof. |
| `siege` | Generated URL workload with successful and failed responses | Per-request native output includes duration, URL and HTTP status. |
| `tsung` | Generated HTTP session | Protocol dump records include elapsed time and status. An explicit XML plan requires text protocol dumps for this reader. |
| `vegeta` | Rate-limited HTTP workload | Native results encoded as JSON supply nanosecond latencies and HTTP status or network error. |
| `grinder` | Jython script with an instrumented Test | Native data log records durations and counts errors. An error count alone leaves its cause unknown. |
| `selenium` | Native pytest script or generated Chrome journey | Native case reports for scripts and measured request transactions for generated journeys. The generated Chrome capture can associate a failed HTTP exchange with its transaction. |
| `playwright` | Playwright Test project running Chromium | The JSON report carries final attempt status and measured steps. With Playwright Test 1.59.1, a single browser context can supply the first main-navigation HTTP status, connect time, latency and total response bytes. A browserless case supplies only its verdict code (200 or 500) to response-code criteria. Unavailable measurements stay absent. A case, a step and an HTTP exchange describe different populations. |
| `apiritif` | Python test or generated HTTP case | Native case result and duration from the JUnit XML report. |
| `pytest` | Python test file with pass, assertion failure, skip and setup failure | JUnit XML describes each case. Missing duration remains unavailable. |
| `junit`, `testng` | JVM test classes | Native XML reports. The reader distinguishes recognizable assertion evidence from generic runtime errors. |
| `mocha` | Node test suite, including a delayed final report | Mocha JSON records the native verdict and case duration. A runtime exception can remain unclassified. |
| `nunit`, `xunit` | .NET project or compiled test assembly | TRX results preserve case identity, verdict and recorded duration. |
| `robot` | Robot suite with variables and tags | xUnit XML supplies case verdicts. The present reader has no keyword-level timeline. |
| `newman` | Postman collection | Newman JSON records HTTP response time and status separately from script assertions. |
| `wdio` | WebdriverIO and ChromeDriver | The configured JUnit reporter supplies native cases. A real Chrome fixture exercised a passing case. |
| `external` | An explicit executable with an argument list | The runner preserves native process exit and output. A process that emits no measured test results produces an empty KPI stream. |
| `external-results-loader` | Reprocess retained test results | Reads supported JTL CSV/XML, Gatling text logs, ApacheBench TSV and aggregate LDJSON. Only the observations present in the input can be recovered. |

For a bridge project, the executor names are `remote-jmeter`, `remote-selenium`, `remote-junit`, `remote-pytest` and `remote-playwright`. Loopback protocol fixtures exercised the bridge contract. Live provider qualification is open. [Bridge setup and accepted input modes](remote.md)

Use the same result filter across engines. Unknown outcomes can still have measured latency. A case with known failure and missing duration can still affect a failure criterion. Choosing the passed population keeps only measurements whose outcome has been established. [Result semantics](results.md) · [Functional input and output details](functional-capabilities.json) · [Which workloads can grow and drain](live-control.md) · [Native tool installation](native-tools.md)

Generated Selenium scenarios accept native pointer actions (`doubleClick`, `contextClick`, `mouseDown`, `mouseUp`, `mouseMove`, `mouseOver`, and `mouseOut`), `submit`, `keys`, and `pauseFor`. For example, `doubleClickByID(canvas)` double-clicks the named element and `pauseFor(150ms)` waits within the measured transaction. Use `keysByID(field): KEY_BACKSPACE` to send a WebDriver key without clearing the input. The structured action form uses the same locator list as `click`.
