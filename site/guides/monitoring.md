# Find the source of a slowdown

Did the app slow down or did your laptop run out of capacity? Run two k6 users against a loopback bookstore for twelve seconds. Compare the target's delay, measured response times and local machine counters on one timeline. No cloud account is required.

## Run the experiment

Use the [preview CLI](#preview) on Linux. Download the [examples](assets/miniperf-examples.zip) and unpack them. Check the [installation guide](installation.md) for k6 before the first run. Start the [fixture](../../examples/monitoring/server.mjs) in one terminal.

```sh
cd examples/monitoring
node server.mjs
```

Open another terminal in the unpacked directory. Inspect [books.yaml](../../examples/monitoring/books.yaml). It sends requests only to port 8789 on your machine. The tool resolver may need the internet to install k6.

```sh
cd examples/monitoring
miniperf -n books.yaml
node timeline.mjs books-results
```

Stop the server with Ctrl+C. Restart it before each run to reset its clock. Use a fresh output directory for each comparison. The target starts at 80 ms, adds a delay 3.5 seconds after its first request, then recovers five seconds later. The same process serves a small Graphite-compatible render endpoint for this lesson.

## Compare three signals

| Artifact | What it measures | Question |
| --- | --- | --- |
| local_monitoring_logs.csv | Generator CPU, memory, disk usage and engine loop | Could the runner keep up? |
| Graphite_logs_application.csv | Configured delay in milliseconds and active requests at the target | When did the target change? |
| maxoperf-kpis.ldjson | Observed requests and elapsed time by label and second | What did users experience? |

The [timeline script](../../examples/monitoring/timeline.mjs) filters to the Books transaction and the all-outcomes series. It joins seconds, omits unavailable values and computes the mean from total milliseconds and count. Adding COMBINED would count the requests twice.

## Read the result

These three one-second samples come from a local run of this fixture. Use your own workload to estimate capacity.

![The delay raised mean latency from 81 to 452 ms while throughput fell from 24 to 4 requests per second. Both recovered.](../assets/monitoring.svg)

| Phase | Target delay | Mean observed | Requests completed in one second |
| --- | --- | --- | --- |
| Before | 80 ms | 81 ms | 24 |
| During | 450 ms | 452 ms | 4 |
| After | 80 ms | 81 ms | 24 |

Two users wait longer for each response, so throughput falls even with no HTTP failures. A poll can miss the exact transition. Compare complete seconds on both sides. For a control run, change the fixture's 450 to 80 and restart it. The dip should disappear. The two processes share your machine, so repeat on separate hosts before diagnosing a real service.

## Monitor a real target

Start with one [Graphite series](../../docs/monitoring-graphite.md) whose units and source you know. Change the address, label and metrics together. Use a reachable read-only endpoint. Graphite reports the last non-null reading in the selected window. Check its freshness separately. Use the [ServerAgent guide](../../docs/monitoring-server-agent.md) for a TCP peer on a trusted network. Confirm the peer's units before setting any limit.

Local CPU, memory and disk usage are percentages. Engine loop is a ratio. Connection counts and disk or network bytes per second use different units. Enable logging to keep local evidence. Use separate labels for the generator, application and database. Verify time synchronization across hosts.

## Decide whether to increase load

- If CPU and loop utilization rise while the service remains steady, repeat at a lower rate or split the load across generators.
- If the target queue and response time rise while generators have headroom, inspect service saturation and the dependencies behind the slow label.
- If a series disappears, check reachability, the query window and clock alignment. Missing samples cannot establish recovery.
- If latency looks good but failures increase, compare the error population and the [failure criteria](../../docs/results.md). Fast rejections can lower a mean.

Use the [local control guide](../../docs/live-control.md) for supported changes. A monitoring sample alone does not stop a test. Set workload criteria explicitly and check the final verdict. See [MaxoPerf monitoring](cloud-monitoring.md) for cloud evidence and notifications.
