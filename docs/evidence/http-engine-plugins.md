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
