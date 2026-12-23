# HTTP engine plugins: acceptance on the packed product

`test/engine-acceptance.test.mjs` packs the checkout, installs the archive into an empty folder and drives the installed `miniperf` command and library against loopback servers. Plugin runs use no `MINIPERF_ALLOW_UNSIGNED_PLUGINS`. Run it with `MINIPERF_TEST_CHROME` set to a Chrome executable. It needs Linux and Node.js 22.18 or later for the TypeScript cases, and takes several minutes. `--test-name-pattern=S10` runs one group.

| Group | What it shows |
| --- | --- |
| S08 | Each plugin part changes what the server or a file sees, from the command and the library. A browser journey uses the parts it accepts. A live `throughput` command reaches a scheduler. |
| S09 | A transport written from the public types sends the same GET, POST, redirect and cookie requests as the default, with the same saved totals. |
| S10 | Stop, Ctrl-C, pause, deadline, iteration and size limits hold. Calls that never return end at their time limit. Secrets and hidden environment values stay out of output and files. Changed origin, method or body is refused. A write that fails after sending arrives once. |
| S11 | Unknown name, wrong kind, bad options and a throwing part name the plugin and the journey line before any request. |
| S13, S14 | A signed package and a project file run from `plugins:` (with consent) and `--plugin`. Without consent or a signature nothing is imported, and `check` and `plan` never import. Editing a plugin or its import changes the revision. |
| S15, S16 | Every scaffolded kind passes `sdk check` and runs. Every command of the engine plugin guide works in an empty folder. |
| S17 | Each native driver and a managed assignment refuse every part, and a browser scenario refuses `transport` and `requestHooks`, with no request and no import. |

## CPU per request without plugins

Revision `af4063e1` against base `93389c2a`, both built, on 2026-12-23. Shared Linux 7.0 host with 16 cores, Node 22.22.0, `scripts/benchmark-http-engine.mjs`, 5 alternating rounds. Other work kept the load average between 16 and 20, so treat differences of 0.03 in a ratio as noise. None of the acceptance tests ran at the same time.

| Workload | Ratio, head to base | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get` | 0.47 | 0.50 | 844 | 398 |
| `flow` | 0.46 | 0.70 | 1,210 | 559 |

No request failed. The goal of 350 µs per `get` request was not reached.

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[868,834,899,787,844],"median":844,"requestsPerSecond":1511},"head":{"cpuUsPerRequest":[400,409,398,393,372],"median":398,"requestsPerSecond":3047},"ratio":0.47,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":5,"base":{"cpuUsPerRequest":[1227,1210,1186,1250,1210],"median":1210,"requestsPerSecond":1085},"head":{"cpuUsPerRequest":[550,569,561,559,548],"median":559,"requestsPerSecond":2226},"ratio":0.46,"failedRequests":0}
```

## CPU per request with an empty request hook

A hook whose `beforeRequest` and `afterResponse` do nothing raises `get` from 352 to 424 µs per request, a ratio of 1.20. Medians of 7 alternating runs of 6 seconds with 64 users on the same shared host, 2026-12-23. No request failed.

| Hook | CPU per request, µs, sorted |
| --- | --- |
| none | 322, 324, 338, 352, 365, 374, 380 |
| empty | 412, 414, 417, 424, 424, 432, 434 |

## Feature parity

| Interface | Status | Evidence or reason |
| --- | --- | --- |
| Shared engine and YAML | changed | `test/engine-plugin-load.test.mjs`, `test/engine-plugin-request.test.mjs`. Journeys without plugins: `test/http-golden.test.mjs` |
| CLI, JSON and exit codes | changed | `--plugin`, `--trust-tools` for plugins and the `Plugins:` line, `test/engine-acceptance.test.mjs` |
| Library and extension SDK | changed | S08 and S09, from the packed library |
| Local MCP and assistant | refused | "entry points that cannot load engine plugins refuse a journey that names them" in `test/engine-plugin-load.test.mjs` |
| TUI | verified unchanged | The screens have no plugin controls |
| Documentation, help and examples | changed | The guide runs as written in S16. `examples/extensions/engine-plugin/verify.test.mjs` runs the example |
| Managed workers | refused | S17 |

## Executor targets

Engine plugins act inside the MiniPerf engine. A native program sends its own requests, so each refusal happens before any request and before a plugin is imported.

| Target | Status | Evidence |
| --- | --- | --- |
| JMeter | gap, refused | S17 |
| k6 HTTP | gap, refused | S17 |
| k6 browser | gap, refused | S17 |
| Gatling | gap, refused | S17 |
| Locust | gap, refused | S17 |
| Selenium | gap, refused | S17 |
| Playwright | changed | A browser journey uses a scheduler, data, a step, an extractor, a check, an output and hooks (S08). It refuses `transport` and `requestHooks` (S17), which would not see page traffic |
