# Native HTTP journey benchmark

Use the benchmark script, `scripts/benchmark-journeys.mjs` in the source repository, to compare two MiniPerf source revisions on the same host. It measures the built-in HTTP executor with the normal scheduler, HTTP status checks and sample writer. The script starts its own loopback server and accepts no arguments. You need a source checkout, Node.js 22.12 or later and write access to the checkout.

After installing dependencies with `npm ci` and building with `npm run build`, run this command from the checkout root.

```sh
node scripts/benchmark-journeys.mjs
```

The script prints one JSON document. Redirect stdout to a fresh file to keep it. Each point runs in a fresh Node process with a 12-second timeout. The parent process serves HTTP on an ephemeral port at `127.0.0.1` and removes the temporary sample directory after each run.

## Read the results

The first request expects HTTP 200 and receives 503. Check that `control` reports one admission, one request, one error and zero completed iterations. The script exits with an error if the control unexpectedly succeeds, a measured journey fails or request counts disagree. Check the build and local socket permissions before rerunning.

Each point has a two-second admission window and a target of 50 starts per second per configured user. The [arrival rate](../site/guides/pace-users.md#schedule-local-load) applies to the whole execution. The four targets are 50, 200, 800 and 3,200 starts per second for 1, 4, 16 and 64 users. Each iteration sends one GET. The server waits 5 ms before replying.

| Field | Interpretation |
| --- | --- |
| `activeUsers` | Distinct user IDs the target saw. Compare with the configured `users`. |
| `admittedPerSecond` | Scheduler admissions divided by the configured window in seconds. |
| `completedPerSecond` | Successful iterations divided by wall time from execution start through draining and flushing samples. |
| `requests`, `errors` | Request samples and failed request samples. The server independently counts requests. |
| `peakRssBytes`, `peakHeapUsedBytes` | Highest observed runner resident memory and used JavaScript heap, sampled at the beginning, every 20 ms and at the end. Short spikes can fall between samples. |
| `loopDelayP99Ms`, `loopDelayMaxMs` | Runner event loop delay from Node's histogram with 5 ms resolution. Expect a baseline near 5 ms. |

A point is marked `saturated` when admissions fall below 95% of the target. `firstSaturatedUsers` gives the first such user count, or `null` if every point met that threshold. Saturation is a measurement and leaves the exit code at zero.

Repeat the run several times on an otherwise idle machine. Record the revision, Node version and CPU limits with each result. Startup within the execution window, timer precision, concurrent CPU load, garbage collection, disk speed and the loopback server can all affect these short runs. Both processes share the host. A shortfall alone cannot identify the bottleneck or predict production, browser or distributed capacity.

## Compare with k6 and Vegeta

`node scripts/benchmark-native-tools.mjs` runs the journey benchmark, then drives a fresh loopback server with k6 and Vegeta at the same user counts and arrival rates (50, 200, 800 and 3,200 starts per second for 1, 4, 16 and 64 users, 2 seconds, 5 ms server delay). Set `MINIPERF_K6_PATH` and `MINIPERF_VEGETA_PATH`, or only one of them. Each row reports the requests the server counted divided by the 2-second window, as a share of the target and of MiniPerf. Dividing by the window keeps each tool's own startup out of the rate. The `p99Ms` values for k6 and Vegeta are request latency. MiniPerf reports event loop delay instead, so do not compare those two fields.

One run on a shared development host (Node 22.22, k6 0.54.0, Vegeta 12.13.0):

| Users | Target per second | MiniPerf | k6 | Vegeta |
| --- | --- | --- | --- | --- |
| 1 | 50 | 48 | 50 | 50 |
| 4 | 200 | 195 | 199 | 200 |
| 16 | 800 | 786 | 800 | 800 |
| 64 | 3,200 | 1,349 | 3,193 | 3,200 |

MiniPerf's native HTTP executor matches the other tools up to 800 starts per second and saturates at 64 users on this host, serving about 42% of the target while k6 and Vegeta reach 100%. Treat the 64-user row as a capacity limit of the single-process HTTP executor, not a defect in the measurement. The runs shared the host with other work and covered one run per point, so repeat them on an idle machine before quoting a figure. Only loopback GET traffic was measured, with no TLS, bodies, extraction or checks beyond the status code.

## Native API engines

`node scripts/benchmark-api-engines.mjs [--engines k6,jmeter] [--gate] [--output FILE]` measures each configured native engine (`MINIPERF_K6_PATH`, `MINIPERF_JMETER_PATH`, `MINIPERF_LOCUST_PATH`, `MINIPERF_GATLING_PROJECT`) against a handwritten Node client sending the same requests at the same users and iterations. Each engine gets a cold, a warm and a four-times longer sustained run. It then injects a slow provider, a provider outage, a saturated evaluator queue, loss of the engine processes and cancellation into a runtime-assertion run.

The numeric limits live in `docs/api-engine-slo.json` and were set before the benchmark: achieved rate as a share of the baseline, p95 and p99 overhead, peak memory of the runner and its children, runner CPU per 1000 requests on the sustained run, dropped requests, leaked processes and false passes. `--gate`, or `node scripts/check-api-engine-slo.mjs RESULTS.json`, exits 1 and names each violated limit. A fault run must never report success, except the slow provider, which must finish.

The baseline and the engine share the host and a loopback server, so the figures show overhead relative to each other, not production capacity. CPU counts the MiniPerf process only. Native engine CPU is not included.
