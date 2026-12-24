# Find a slowdown with server metrics

Did the app slow down or did your laptop run out of capacity? Run two k6 users against a loopback bookstore for twelve seconds. Compare the target's delay, measured response times and local machine counters on one timeline. No cloud account is required.

[Choose a monitoring source and copy its YAML](../../docs/monitoring-sources.md) for a workload or journey. Each example includes a check and any required permission.

## Run the experiment

Use the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html) on Linux. Download the [examples](https://miniperf.io/assets/miniperf-examples.zip) and unpack them. Check the [installation guide](installation.md) for k6 before the first run. Start the [fixture](../../examples/integrations/monitoring/server.mjs) in one terminal.

```sh
cd examples/integrations/monitoring
node server.mjs
```

Open another terminal in the unpacked directory. Inspect [books.yaml](../../examples/integrations/monitoring/books.yaml). It sends requests only to port 8789 on your machine. The tool resolver may need the internet to install k6.

The file [`books.yaml`](../../examples/integrations/monitoring/books.yaml):

<!-- file: examples/integrations/monitoring/books.yaml -->
```yaml
# Compare the generator's counters with a controlled delay in the target.
# Start server.mjs in this folder first. Restart it before repeating the test.
settings:
  artifactsDir: books-results
  checkInterval: 250ms
execution:
  - executor: k6
    scenario: browse
    concurrency: 2
    holdFor: 12s
scenarios:
  browse:
    requests:
      - url: http://127.0.0.1:8789/books
        label: Books
services:
  - module: monitoring
    local:
      - label: generator
        metrics: [cpu, mem, disk-space, engine-loop]
        interval: 1s
        logging: true  # Write the local CSV even with no remote reporter.
    graphite:
      - label: application
        address: http://127.0.0.1:8789
        metrics: [books.delay_ms, books.active]  # Values come from the target.
        interval: 1s
        logging: true
reporting:
  - module: final-stats
```

```sh
cd examples/integrations/monitoring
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

The [timeline script](../../examples/integrations/monitoring/timeline.mjs) filters to the Books transaction and the all-outcomes series. It joins seconds, omits unavailable values and computes the mean from total milliseconds and count. Adding COMBINED would count the requests twice.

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

Start with one [Graphite series](https://miniperf.io/library/ref-modules.html#graphite-series) whose units and source you know. Change the address, label and metrics together. Use a reachable read-only endpoint. Graphite reports the last non-null reading in the selected window. Check its freshness separately. Use the [ServerAgent guide](https://miniperf.io/library/ref-modules.html#serveragent-peers) for a TCP peer on a trusted network. Confirm the peer's units before setting any limit.

Local CPU, memory and disk usage are percentages. Engine loop is a ratio. Connection counts and disk or network bytes per second use different units. Enable logging to keep local evidence. Use separate labels for the generator, application and database. Verify time synchronization across hosts.

## Decide whether to increase load

- If CPU and loop utilization rise while the service remains steady, repeat at a lower rate or split the load across generators.
- If the target queue and response time rise while generators have headroom, inspect service saturation and the dependencies behind the slow label.
- If a series disappears, check reachability, the query window and clock alignment. Missing samples cannot establish recovery.
- If latency looks good but failures increase, compare the error population and the [failure criteria](../../docs/results.md). Fast rejections can lower a mean.

Use the [local control guide](../../docs/live-control.md) for supported changes. A monitoring sample alone does not stop a test. Set workload criteria explicitly and check the final verdict. See [MaxoPerf monitoring](cloud-monitoring.md) for cloud evidence and notifications.

## Collect all three sources on Linux

Stop the original server first. From `examples/integrations/monitoring`, start [peer.mjs](../../examples/integrations/monitoring/peer.mjs) with `node peer.mjs`. It serves the bookstore and Graphite on port 8789 and a small ServerAgent protocol fixture on port 8790. Both bind to loopback. Run the [three-source example](../../examples/integrations/monitoring/three-sources.yaml) from the same directory in another terminal.

The file [`three-sources.yaml`](../../examples/integrations/monitoring/three-sources.yaml):

<!-- file: examples/integrations/monitoring/three-sources.yaml -->
```yaml
# Start peer.mjs first. It serves the bookstore, Graphite and a TCP test peer.
# Compare machine load, application delay and process memory in one 12-second run.
settings:
  artifactsDir: three-results
  checkInterval: 250ms
execution:
  - executor: k6
    scenario: browse
    concurrency: 2
    holdFor: 12s
scenarios:
  browse:
    requests:
      - url: http://127.0.0.1:8789/books
        label: Books
services:
  - module: monitoring
    local:
      - label: generator
        # Linux only. Disk and network rates include activity from other processes.
        metrics: [cpu, mem, disk-space, engine-loop, bytes-recv, bytes-sent, disk-read, disk-write, conn-all]
        interval: 1s
        logging: true  # Write the local CSV even with no remote reporter.
    graphite:
      - label: application
        address: http://127.0.0.1:8789
        metrics: [books.delay_ms, books.active]  # Values come from the target.
        interval: 1s
        logging: true
    # The fixture subscribes over TCP and measures the bookstore process.
    server-agent:
      - address: 127.0.0.1:8790
        label: bookstore
        metrics: [process.rss_bytes]  # Custom fixture metric in bytes.
        interval: 1s
        timeout: 3s
        logging: true
reporting:
  - module: final-stats
```

```sh
miniperf -n three-sources.yaml
node timeline.mjs three-results
head -n 4 three-results/SAlogs_127.0.0.1_8790.csv
head -n 4 three-results/local_monitoring_logs.csv
```

The timeline shows the application delay and generator load alongside the Books transactions. Match the first column of the peer CSV to the same epoch second. Divide `process.rss_bytes` by 1,048,576 to get the bookstore process's resident memory in MiB. This metric belongs to the fixture. When you connect an actual ServerAgent, replace the address and metric with a supported subscription and confirm its units.

### Rehearse a missing signal

Stop the fixture with Ctrl+C. Start `node peer.mjs --disconnect`, then repeat the command in a fresh directory with the example files. The peer sends one reading and closes. Expect exit code 1 and **ServerAgent disconnected during monitoring**, even when every HTTP request passed. Stop the fixture when finished.

A failed Graphite poll instead clears cached measurements, emits a warning and retries at the next interval. A quiet TCP subscription can remain open without new samples. Check the last observation time for each source before comparing values. For external health reporting, see the [service and reporter settings](../../docs/services.md).
