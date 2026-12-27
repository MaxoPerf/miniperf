# What each native API driver supports

What an `executor: http` plan supports when k6, JMeter, Locust or Gatling runs it (`driver:` or `run --executor`), compared with the built-in journey runner. A row marked "No" is rejected before any traffic. Tests named below that start an engine are skipped unless that engine is configured.

| Journey feature | Native drivers | Tests under `test/` |
| --- | --- | --- |
| Ordered requests with an exact status, headers and body | Yes. `status` is required and redirects are not followed | `api-native-plan`, `api-native-payload` |
| Extraction and query correlation | Yes. `compile` also links sentence-compiled requests by probing the target (`--correlate`). <a id="no-correlate"></a>There is no opt-out flag, because probing is off unless you ask for it | `api-autolink`, `api-correlation*`, `api-location-correlation`, `api-header-correlation` |
| Cookie, XML and HTML-input extraction (`setCookie`, `xml`, `html` selectors) | k6 and Locust only. JMeter and Gatling reject these selectors before any request (`not emitted ... yet`) until their plugins read them | `api-body-selectors`, `api-body-selectors-k6` (real k6: one value, missing, duplicate and malformed fail closed); plugin readers pinned from `MaxoPerf/load-testing-plugins` |
| Runtime AI `assert`, `act`, `type`, `read`, `tools` | Yes in local plans without AI controls. Plans containing AI controls, managed runs and free runtimes accept only tool-free `assert` | `api-native-actions`, `api-native-broker`, `api-free-native` |
| Reusable flows and directives | Yes with `run --executor`. Directives only guide response assertions | `api-native-flows`, `api-native-flow-cli` |
| CSV and inline datasets | `run --executor` only. Not in portable projects or managed drivers | `api-native-datasets` |
| Think time | Yes | `api-native-think-time` |
| `rampUp` | Local `run --executor` and reviewed native HTTP control journeys with fixed users and iterations. Maximum one hour for control plans, whole seconds for JMeter and whole milliseconds for Gatling. Partitioned control runs reject ramps | `api-native-ramp` |
| Drain and run deadline with measured requests kept | Yes. Gatling reports results in batches, and the run fails if it cannot stop within 10 seconds | `api-native-stop` |
| Source map from native results back to YAML | Yes for `compile --executor --output`: `source-map.json` maps each request label, as it appears in native samples and errors, to its YAML step path. Portable projects and the files a run executes do not carry it. A new directory is required, so an export never overwrites earlier files | `api-native-cli` |
| Branch on an extracted value: `if: {var, equals}` with `then` and `else` | Yes on k6, Locust, JMeter (If Controller, real JMeter 5.6.3) and Gatling (`doIf`, real Gatling 3.13.5). Portable projects reject it before traffic, naming the step | `api-intent-branches`, `api-intent-engines`, `api-native-unsupported` |
| Bounded `repeat` (1 to 20) of request steps | Yes on every engine. MiniPerf unrolls the copies into numbered steps, `step-N.M.rK`, and the source map points each at the authored step | `api-intent-branches` |
| `request.retry` with the journey keys `attempts`, `delayMs`, `statuses` | Yes on all four engines, bodyless GET or HEAD only. A retried step extracts from the response with the expected status. Repeats show as extra samples of the same step label | `api-native-retry` |
| `request.upload`: one multipart file part from literal content | Yes on all four engines. POST, PUT or PATCH without `body`, `json` or a content type | `api-native-upload`, `api-intent-engines` |
| `request.cleanup: true`: runs after the other steps, even after a failure | Yes on all four engines. The failed step still fails the run. A Gatling plan with `if`, `retry` or `cleanup` asserts zero failed requests but no fixed request count | `api-intent-branches`, `api-intent-engines` |
| Auth refresh on a declared status, loops over data and transactions | No | `api-native-unsupported` |
| Lifecycle hooks, profiles, plugins and custom code | [Frozen local HTTP control plans](https://miniperf.io/library/ref-cli.html#native-ai-control-exports) accept reviewed project and control hooks with trusted local code. Other hooks, profiles and plugins have no native translation here | `control-native-extensions`, `api-native-unsupported` |
| Several `executor: http` executions, each with its own scenario, users, iterations and `rampUp` | Yes with `run`, `plan` and `compile --executor`. Groups start together and each runs as its own native program. The preview adds users and requests per group and in total, capped at 16 groups and 10,000 users. An identical repeat, an unknown scenario or an unused dataset or tool is refused before traffic. Labels are `group/step`. Staged starts, portable projects and managed drivers are not offered | `api-native-groups` |
| Mixed API and browser phases in one plan | No. Run each phase as its own project | `api-native-groups`, `api-native-unsupported` |
| `duration`, `holdFor`, `arrivalRate`, `rampWorkers` | No | `api-native-ramp`, `journey-native-assignment` |
| AI branches, decisions and bounded loops | See [native AI control exports](https://miniperf.io/library/ref-cli.html#native-ai-control-exports) for setup, limits and approval | `control-native-http` |
| Resizing a running journey | No | `api-native-unsupported` |
| Browser steps, screenshots and traces | No. Use the browser executor | |

For engine-specific scheduling, such as thread groups, arrival-rate executors, load shapes or injection profiles, run a native script or project instead. MiniPerf does not translate it.

Every key the native plan accepts carries a browser-parity decision in `api-browser-parity.json`. `test/api-browser-parity.test.mjs` fails when a new key has none.
