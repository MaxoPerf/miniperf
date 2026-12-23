# HTTP engine: several cores

Revision `78037837`, built with `npm run build`, measured on 2026-12-23 with Node 22.22.0 on a shared Linux 7.0 virtual machine with 16 AMD EPYC-Rome virtual CPUs. Other work kept the load average between 15 and 25, above the number of CPUs for most runs. No test of this change ran during a measurement. `docs/journey-benchmark.md` describes the workloads.

## Scaling

The target is at least 2.5 times the requests per second of one core with four cores, on an idle host with at least eight CPUs. It is met in the runs below: 3.79 to 3.96 times.

Revision `0fe713e6`, measured later on 2026-12-23 on the same machine when it was 74% to 87% idle, so about 12 of its 16 CPUs were free. It was not fully idle. `node scripts/benchmark-http-engine.mjs --head . --workload get --cores 1,2,4 --users 256 --duration 6000`, three runs:

| Idle before and after | 1 core, requests/s | 2 cores | 4 cores | 4 cores to 1 | 4 cores to the best 1 core |
| --- | ---: | ---: | ---: | ---: | ---: |
| 79%, 79% | 2,796 | 4,629 | 10,605 | 3.79 | 2.84 |
| 81%, 87% | 2,969 | 5,290 | 11,771 | 3.96 | 3.15 |
| 83%, 74% | 3,085 | 5,238 | 11,799 | 3.82 | 3.16 |

The best rate of one core is 3,735 requests per second, with 64 users. With 64 users four cores reach 7,419, a factor of 1.99, for the reason given below. No request failed.

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":256,"head":[{"cores":1,"requestsPerSecond":2796},{"cores":2,"requestsPerSecond":4629},{"cores":4,"requestsPerSecond":10605}],"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":256,"head":[{"cores":1,"requestsPerSecond":2969},{"cores":2,"requestsPerSecond":5290},{"cores":4,"requestsPerSecond":11771}],"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":256,"head":[{"cores":1,"requestsPerSecond":3085},{"cores":2,"requestsPerSecond":5238},{"cores":4,"requestsPerSecond":11799}],"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"head":[{"cores":1,"requestsPerSecond":3735},{"cores":2,"requestsPerSecond":5592},{"cores":4,"requestsPerSecond":7419}],"failedRequests":0}
```

CPU per request against `93389c2a` in the same conditions, 5 rounds each: `get` 0.48 (760 to 366 µs, limit 0.50) and `flow` 0.45 (1,090 to 496 µs, limit 0.70).

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[795,743,760,767,752],"median":760,"requestsPerSecond":1847},"head":{"cpuUsPerRequest":[372,366,366,354,342],"median":366,"requestsPerSecond":3548},"ratio":0.48,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":5,"base":{"cpuUsPerRequest":[1080,1090,1121,1086,1113],"median":1090,"requestsPerSecond":1320},"head":{"cpuUsPerRequest":[489,532,496,510,496],"median":496,"requestsPerSecond":2717},"ratio":0.45,"failedRequests":0}
```

### Under load

The first measurement used 64 users and gave a factor of 1.98 to 2.13. Each user waits for its response, and the server answers after 5 ms, so 64 users can send at most 12,800 requests per second, and 7,000 when a response takes 9 ms. That run measures response time as much as cores. With 256 users the cores are the limit, and the factor is 3.25 to 3.68. The benchmark script got `--users` in `8bcd7761`, which changes no source of the engine.

One core is slower with 256 users than with 64, which raises the factor. The last column therefore divides by the best rate of one core with 64 users, 3,678 requests per second. It is 2.51 to 2.91.

`node scripts/benchmark-http-engine.mjs --head . --workload get --cores 1,2,4 --users 256 --duration 6000`, three runs in a row:

| Load average | 1 core, requests/s | 2 cores | 4 cores | 4 cores to 1 | 4 cores to the best 1 core |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 13.8 | 2,911 | 5,031 | 10,721 | 3.68 | 2.91 |
| 15.2 | 2,900 | 4,608 | 9,436 | 3.25 | 2.57 |
| 18.6 | 2,778 | 5,022 | 9,249 | 3.33 | 2.51 |

No request failed.

### With 64 users

A later run at load 15 gave 3,678, 6,118 and 7,661 requests per second, a factor of 2.08.

`node scripts/benchmark-http-engine.mjs --head . --workload get --cores 1,2,4 --duration 6000`, three runs in a row. The load average is that of the minute before each run.

| Load average | 1 core, requests/s | 2 cores | 4 cores | 4 cores to 1 |
| ---: | ---: | ---: | ---: | ---: |
| 19.5 | 3,282 | 5,277 | 6,997 | 2.13 |
| 19.0 | 3,356 | 5,702 | 6,813 | 2.03 |
| 18.1 | 3,599 | 5,628 | 7,123 | 1.98 |

No request failed.

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"head":[{"cores":1,"requestsPerSecond":3282},{"cores":2,"requestsPerSecond":5277},{"cores":4,"requestsPerSecond":6997}],"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"head":[{"cores":1,"requestsPerSecond":3356},{"cores":2,"requestsPerSecond":5702},{"cores":4,"requestsPerSecond":6813}],"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"head":[{"cores":1,"requestsPerSecond":3599},{"cores":2,"requestsPerSecond":5628},{"cores":4,"requestsPerSecond":7123}],"failedRequests":0}
```

### Profile

The same journey (64 users, one GET, 5 ms server delay, 10 s) with the CPU time of each thread read from `/proc`. Load average 16 to 24. The request totals include thread startup, so they are not rates to compare with the table above.

| Cores | Requests | Writing thread CPU, s | CPU of each user thread, s | Writing thread, µs per request |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 35,528 | 10.56 (also runs the users) | | 297 |
| 2 | 63,587 | 2.44 | 9.52, 9.49 | 38 |
| 4 | 85,921 | 2.85 | 7.07 to 7.20 | 33 |
| 8 | 71,564 | 2.57 | 4.63 to 4.76 | 36 |

- **The user threads did not get a whole CPU each.** With four threads each used about 7 s of CPU in a run of about 10 s, and with eight about 4.7 s. A CPU profile of the four threads shows 23% to 25% idle time. Eight cores sent fewer requests than four on this loaded host.
- **The writing process was not the limit.** At 33 to 38 µs per request it would fill one CPU near 26,000 requests per second. This is an estimate from CPU time, not a measured ceiling.
- **The benchmark server was not the limit.** In a repeat with four cores it used 5.3 s of CPU in 10 s.
- **Inside a user thread** the largest self times are socket writes (`writeLatin1String`, 9% to 10%), garbage collection (4% to 5%), `performRequest` (4% to 5%) and microtasks (3% to 4%). Module loading and the copy of the prepared project show a few percent each in these short runs. None is specific to running on several cores.

The rate at which the writing process becomes the limit was not reached and is not measured.

## CPU per request without plugins, again

`node scripts/benchmark-http-engine.mjs --base BASE --head . --workload W`, base `93389c2a`, 5 alternating rounds. Load average before the runs: 19.5 for `get`, 23.0 for `flow`.

| Workload | Ratio, head to base | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get` | 0.47 | 0.50 | 847 | 399 |
| `flow` | 0.46 | 0.70 | 1,229 | 566 |

Both limits are met. The goal of 350 µs per `get` request is not.

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":5,"base":{"cpuUsPerRequest":[889,847,826,805,866],"median":847,"requestsPerSecond":1497},"head":{"cpuUsPerRequest":[416,409,399,390,379],"median":399,"requestsPerSecond":2933},"ratio":0.47,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":5,"base":{"cpuUsPerRequest":[1353,1153,1248,1229,1209],"median":1229,"requestsPerSecond":1132},"head":{"cpuUsPerRequest":[577,573,566,547,542],"median":566,"requestsPerSecond":2354},"ratio":0.46,"failedRequests":0}
```

## Behavior

`test/cores-acceptance.test.mjs` drives the packed command:

| Case | What it shows |
| --- | --- |
| S04 | 1, 2 and 4 cores give the same URLs, user ids and saved totals with fixed iterations. Timed runs save what the server saw. Arrival counts stay within 2% of one core. All threads take their arrivals from one shared grid, so a slow user in one of them does not lower the rate. |
| S06 | `--cores 2` is refused before any request for shared variables, shared steps, hooks, `initialConcurrency`, `rampWorkers`, browser scenarios, `judge` steps, AI steps, tools, MCP servers and failed-exchange capture, and for more cores than users. `auto` shows the reason. |
| S07 | Pause, resume, a scheduler rate and stop reach both cores. A thread that exits and Ctrl-C end the run with readable samples. |

The reasons for a native driver, a managed run and debugging are checked in `test/journey-cores.test.mjs`, not through the packed command. `miniperf run` refuses a native driver journey with AI controls earlier, for want of a runtime provider. `test/journey-managed.test.mjs` shows that a managed run is unchanged. The stall of one second under an arrival rate is in `test/journey-cores.test.mjs`.

## Simplicity review

Author's own review. No independent reader has done it.

| Question | Before | After |
| --- | --- | --- |
| Shortest way to use more CPUs | Start several processes and merge the results by hand | `miniperf run journey.yaml`, no option |
| New syntax | | One option, `--cores N\|auto`, and `cores` in the SDK. No YAML key. |
| Explicit and short form | | `--cores auto` is the default and behaves the same as no option. |
| Counterexample | | `--cores 4` with 3 users or with shared variables fails before traffic and names what to remove. |
| What stays complex, and why | | A scheduler plugin needs an explicit number, because one that ignores `partition` would multiply its load. |

## Executor targets

`--cores` is a known gap for all seven targets. Native programs manage their own threads and browsers already run as separate processes. The feature matrix records it, and engine plugins have their own recorded gap.

| Target | Status | Reason |
| --- | --- | --- |
| JMeter | gap | Uses its own threads. No JMeter code changed. |
| k6 HTTP | gap | Uses its own virtual users. |
| k6 browser | gap | Same reason. |
| Gatling | gap | Uses its own threads. |
| Locust | gap | Uses its own processes. |
| Selenium | gap | Browser scenarios stay on one core. |
| Playwright | gap | Browser scenarios stay on one core and `auto` says so. |
