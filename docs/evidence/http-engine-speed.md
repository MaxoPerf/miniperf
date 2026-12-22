# HTTP engine: CPU per request with the new request path

Revision `40e1a358` against base `93389c2a`, both built with `npm run build`. It includes the new request path and the cheaper sample writes. Measured on 2026-12-22 on a shared Linux 7.0 host with 16 AMD EPYC-Rome cores, Node 22.22.0. Treat differences of 0.03 in a ratio as noise. `docs/journey-benchmark.md` describes the workloads.

| Workload | Ratio, head to base | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get` | 0.46 | 0.50 | 800 | 365 |
| `flow` | 0.46 | 0.70 | 1,137 | 517 |

An earlier run of the same request path on a busier host gave 0.48 for `get` and 0.45 for `flow`. The goal of 350 µs per `get` request was not reached.

## Ratios after each step

These runs cover the request path alone, before the sample writes were merged.

| Step | `get` | `flow` |
| --- | ---: | ---: |
| One-hop transport instead of `fetch` | 0.62 | 0.57 |
| One deadline per request | 0.64 | 0.54 |
| Prepared steps and fixed header layers | 0.50, later 0.52 | 0.46 |
| Fixed timeout and address worked out once | 0.48, repeated 0.49 | 0.47 |

## Where `get` still spends CPU

Self time of the client process from `node --cpu-prof` on a 20 s run, before the last step, without idle time: socket writes (`writeLatin1String`) 13.9%, `performRequest` 4.8%, garbage collection 4.8%, microtasks 4.7%, the step sample `measure` 2.4%, sending through the transport 2.3%, URL parsing 2.0%, sample writing and percentile buckets about 5% together. The last step removed the repeated URL parse and timeout parse that this profile named.

## Raw output

Load averages are those of `uptime` before each run.

`get`, load 4.58, 7.83, 11.55:

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[795,781,826,800,808],"median":800,"requestsPerSecond":1764},"head":{"cpuUsPerRequest":[365,360,369,373,357],"median":365,"requestsPerSecond":3580},"ratio":0.46,"failedRequests":0}
```

`flow`, load 4.08, 7.15, 11.10:

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":5,"base":{"cpuUsPerRequest":[1137,1073,1105,1156,1139],"median":1137,"requestsPerSecond":1269},"head":{"cpuUsPerRequest":[517,492,512,530,539],"median":517,"requestsPerSecond":2640},"ratio":0.46,"failedRequests":0}
```

## Behavior

`test/http-golden.test.mjs` (110 cases) and `test/engine-acceptance.test.mjs` compare requests, samples, saved totals and errors with the record of the base. The one intended difference in what is sent: a 421 response now reaches the journey. `fetch` sent such a request again without saying so, including writes. A multipart request that is cancelled before anything is sent now reports `AbortError`. It reported an uncertain delivery before.

## Feature parity

| Interface | Status | Evidence or reason |
| --- | --- | --- |
| Shared engine and YAML | changed | Golden cases, `test/http-transport.test.mjs`, `test/http-prepare.test.mjs` |
| MiniPerf YAML keys | verified unchanged | No key added or renamed. The schema is the same. |
| Schemas, fixtures and generated types | verified unchanged | No schema file changed |
| CLI, JSON and exit codes | verified unchanged | Packed command cases in `test/engine-acceptance.test.mjs` |
| TUI and plain output | verified unchanged | No output code changed |
| Library and extension SDK | verified unchanged | Lifecycle plugin case through the installed package |
| Local MCP and assistant | verified unchanged | `test/qualify-mcp.mjs` with Chrome: 135 passed, 2 native driver cases skipped, the same as the base |
| AI providers and installed agents | verified unchanged | Evidence capture test: default headers are never masked. No live provider run. |
| Agent skill and examples | verified unchanged | Example journeys through the packed command |
| Documentation, help and runnable examples | changed | `docs/journey-benchmark.md` and `docs/journey-internals.md`. The release note names the 421 difference. |
| Syntax, YAML and examples review | out of scope | No syntax change |
| Regression and integration tests | changed | New tests above |
| Managed workers | out of scope | They receive the change through a later version update |

## Executor targets

| Target | Status | Reason |
| --- | --- | --- |
| JMeter | out of scope | Native program with its own HTTP client. Its driver code is unchanged. |
| k6 HTTP | out of scope | Same reason |
| k6 browser | out of scope | Same reason |
| Gatling | out of scope | Same reason |
| Locust | out of scope | Same reason |
| Selenium | out of scope | Same reason |
| Playwright | changed for request steps | HTTP request steps of a browser scenario use this path, page traffic does not. Tested in `test/engine-acceptance.test.mjs`. |
