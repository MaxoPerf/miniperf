# Built-in parts as one plugin: checks

Every part that ships with MiniPerf is an entry of the plugin `miniperf`. `miniperf plugin list --built-in` prints them. These checks compare the change with the revision before it, on 2026-12-23.

| Question | Check | Result |
| --- | --- | --- |
| Is every part listed? | `test/builtin-plugin.test.mjs`, `test/builtin-plugin-journeys.test.mjs` and `test/builtin-plugin-hosts.test.mjs` compare the entries with the source | Equal |
| Do MCP clients see the same tools? | Tools, schemas, annotations, resources, prompts and start errors for 2,048 combinations of start options | No difference |
| Does an import behave the same? | 36 values of `data-format`, each with a directory, pattern, tail, error file, group mode and version | Same reader, message and order of errors |
| Does a journey that names `miniperf:pacing` and `miniperf:http` run as without them? | Requests, samples and totals with ramp-up, arrival rate, two cores and a managed assignment | Equal |

## CPU per request

Revision `eec8aa51` against `af305c7e`, both built. Shared Linux 7.0 host with 16 cores, Node 22.22.0, `scripts/benchmark-http-engine.mjs`, 15 alternating rounds. The load average was between 5 and 16, because other work ran on the host.

| Workload | Ratio, head to base | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get`, first run | 1.03 | 1.03 | 368 | 377 |
| `get`, second run | 1.02 | 1.03 | 370 | 376 |
| `flow` | 1.02 | 1.03 | 539 | 551 |

No request failed. The difference is smaller than the spread between rounds.

### Again, after `main` was merged

Revision `c46affdd` against `606ad5c0`, and `552ef8c3` against `dc4b4328`. Both pairs have the same request code. The load average was between 6 and 12.

| Workload | Rounds | Ratio | Limit |
| --- | ---: | ---: | ---: |
| `get` | 15 and 15 | 1.00 and 0.99 | 1.03 |
| `flow` | 45 in three runs | 1.04, 95% interval 1.01 to 1.06 | 1.03 |

`flow` does not meet its limit in this benchmark, which runs for 4 seconds. In five pairs of 20 seconds its medians were 340.5 and 347.7 µs, a ratio of 1.02. CPU profiles of 20 seconds show 329.5 and 329.9 µs per request, and no function differs by more than about 1 µs. No single cause was found.

### On a quieter host

Revision `b3b5bb01` against `0fe713e6`, 15 rounds each, with the host 69% to 88% idle. Both are within the limit, so the excess above is not confirmed.

| Workload | Ratio | Limit | Base median, µs | Head median, µs |
| --- | ---: | ---: | ---: | ---: |
| `get` | 1.02 | 1.03 | 384 | 391 |
| `flow` | 0.98 | 1.03 | 541 | 527 |

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":15,"base":{"cpuUsPerRequest":[376,382,364,370,384,397,364,385,385,406,421,375,390,399,356],"median":384,"requestsPerSecond":3378},"head":{"cpuUsPerRequest":[360,381,391,394,398,362,370,376,370,391,405,404,403,399,391],"median":391,"requestsPerSecond":3337},"ratio":1.02,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":15,"base":{"cpuUsPerRequest":[521,552,530,545,534,504,531,506,567,541,548,560,546,490,546],"median":541,"requestsPerSecond":2555},"head":{"cpuUsPerRequest":[512,540,506,522,518,511,538,551,547,527,524,511,557,529,554],"median":527,"requestsPerSecond":2592},"ratio":0.98,"failedRequests":0}
```

Against the engine before all of this work (`93389c2a`), 5 rounds each: `get` 0.46 (798 to 369 µs), `flow` 0.46 (1,151 to 533 µs).

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":15,"base":{"cpuUsPerRequest":[411,414,398,371,363,378,357,397,381,362,358,368,357,365,357],"median":368,"requestsPerSecond":3488},"head":{"cpuUsPerRequest":[411,402,387,337,370,370,375,375,393,351,345,377,384,387,384],"median":377,"requestsPerSecond":3421},"ratio":1.03,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":15,"base":{"cpuUsPerRequest":[519,551,542,575,519,546,630,539,569,530,548,527,523,532,534],"median":539,"requestsPerSecond":2491},"head":{"cpuUsPerRequest":[569,576,574,527,546,582,583,551,581,580,538,517,529,526,547],"median":551,"requestsPerSecond":2424},"ratio":1.02,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":15,"base":{"cpuUsPerRequest":[365,391,359,388,370,394,383,379,373,360,345,366,373,337,366],"median":370,"requestsPerSecond":3428},"head":{"cpuUsPerRequest":[394,372,369,381,374,386,398,382,373,383,361,376,365,376,367],"median":376,"requestsPerSecond":3389},"ratio":1.02,"failedRequests":0}
```

## Executor targets

Every executor module is now an entry of the built-in plugin. The modules themselves did not change. `test/builtin-plugin.test.mjs` checks that a bare name, its full name and the legacy class name run the same executor, and that a run imports only the executors it uses.

| Target | Status | Reason |
| --- | --- | --- |
| JMeter | loading changed, behavior unchanged | Same executor module. No run with the real program was made for this change. |
| k6 HTTP | loading changed, behavior unchanged | Same |
| k6 browser | loading changed, behavior unchanged | Same |
| Gatling | loading changed, behavior unchanged | Same |
| Locust | loading changed, behavior unchanged | Same |
| Selenium | loading changed, behavior unchanged | Same |
| Playwright | changed for request steps | Transport, checks and extractors come from the registry. Golden cases and `test/builtin-plugin-journeys.test.mjs` |
