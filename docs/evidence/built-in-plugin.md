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

```json
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":15,"base":{"cpuUsPerRequest":[411,414,398,371,363,378,357,397,381,362,358,368,357,365,357],"median":368,"requestsPerSecond":3488},"head":{"cpuUsPerRequest":[411,402,387,337,370,370,375,375,393,351,345,377,384,387,384],"median":377,"requestsPerSecond":3421},"ratio":1.03,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"flow","users":64,"rounds":15,"base":{"cpuUsPerRequest":[519,551,542,575,519,546,630,539,569,530,548,527,523,532,534],"median":539,"requestsPerSecond":2491},"head":{"cpuUsPerRequest":[569,576,574,527,546,582,583,551,581,580,538,517,529,526,547],"median":551,"requestsPerSecond":2424},"ratio":1.02,"failedRequests":0}
{"schemaVersion":1,"node":"v22.22.0","workload":"get","users":64,"rounds":15,"base":{"cpuUsPerRequest":[365,391,359,388,370,394,383,379,373,360,345,366,373,337,366],"median":370,"requestsPerSecond":3428},"head":{"cpuUsPerRequest":[394,372,369,381,374,386,398,382,373,383,361,376,365,376,367],"median":376,"requestsPerSecond":3389},"ratio":1.02,"failedRequests":0}
```
