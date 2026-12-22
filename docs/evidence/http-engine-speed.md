# HTTP engine: CPU per request with the new request path

Revision `a4f48492` against base `93389c2a`, both built with `npm run build`. Measured on 2026-12-22 on a shared Linux 7.0 host with 16 AMD EPYC-Rome cores, Node 22.22.0. Other work ran on the host the whole time, so treat differences of 0.03 in a ratio as noise. `docs/journey-benchmark.md` describes the workloads.

| Workload | Ratio, head to base | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get` | 0.48 | 0.50 | 841 | 403 |
| `flow` | 0.47 | 0.70 | 1,179 | 549 |

The `get` margin is small. Repeated runs of the same source gave 0.49, and the revision just before the last change to fixed steps gave 0.50 and 0.52. The goal of 350 µs per `get` request was not reached. These figures include only the request path change.

## Ratios after each step

| Step | `get` | `flow` |
| --- | ---: | ---: |
| One-hop transport instead of `fetch` | 0.62 | 0.57 |
| One deadline per request | 0.64 | 0.54 |
| Prepared steps and fixed header layers | 0.50, later 0.52 | 0.46 |
| Fixed timeout and address worked out once | 0.48, repeated 0.49 | 0.47 |

## Where `get` still spends CPU

Self time of the client process from `node --cpu-prof` on a 20 s run, before the last step, without idle time: socket writes (`writeLatin1String`) 13.9%, `performRequest` 4.8%, garbage collection 4.8%, microtasks 4.7%, the step sample `measure` 2.4%, sending through the transport 2.3%, URL parsing 2.0%, sample writing and percentile buckets about 5% together. The last step removed the repeated URL parse and timeout parse that this profile named.

## Raw output

Load averages are those of `uptime` before and after each run.

`get`, load 27.90, 16.00, 13.91 and 33.81, 20.59, 15.66:

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[843,830,841,843,818],"median":841,"requestsPerSecond":1597},"head":{"cpuUsPerRequest":[386,398,416,412,403],"median":403,"requestsPerSecond":3046},"ratio":0.48,"failedRequests":0}
```

`get` repeated, load 27.97, 21.41, 16.26 and 26.85, 22.39, 16.91:

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[808,818,822,780,787],"median":808,"requestsPerSecond":1645},"head":{"cpuUsPerRequest":[400,403,386,417,388],"median":400,"requestsPerSecond":3012},"ratio":0.49,"failedRequests":0}
```

`flow`, load 33.81, 20.59, 15.66 and 28.84, 21.46, 16.25:

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":5,"base":{"cpuUsPerRequest":[1187,1163,1194,1122,1179],"median":1179,"requestsPerSecond":1160},"head":{"cpuUsPerRequest":[564,520,527,550,549],"median":549,"requestsPerSecond":2310},"ratio":0.47,"failedRequests":0}
```

## Behavior

`test/http-golden.test.mjs` (110 cases) and `test/engine-acceptance.test.mjs` compare requests, samples, saved totals and errors with the record of the base. The one intended difference: a 421 response now reaches the journey. `fetch` sent such a request again without saying so, including writes.

## Feature parity

| Interface | Status | Evidence or reason |
| --- | --- | --- |
| Shared engine and YAML | changed | Golden cases, `test/http-transport.test.mjs`, `test/http-prepare.test.mjs` |
| MiniPerf YAML keys | verified unchanged | No key added or renamed. The schema is the same. |
| Schemas, fixtures and generated types | verified unchanged | No schema file changed |
| CLI, JSON and exit codes | verified unchanged | Packed command cases in `test/engine-acceptance.test.mjs` |
| TUI and plain output | verified unchanged | No output code changed |
| Library and extension SDK | verified unchanged | Lifecycle plugin case through the installed package |
| Local MCP and assistant | unverified | They call the same request function. `npm run test:mcp` was not run. |
| AI providers and installed agents | verified unchanged | Evidence capture test: default headers are never masked. No live provider run. |
| Agent skill and examples | verified unchanged | Example journeys through the packed command |
| Documentation, help and runnable examples | unverified | The 421 difference still needs a release note |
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
