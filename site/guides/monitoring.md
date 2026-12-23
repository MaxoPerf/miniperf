# Find the source of a slowdown

Did the app slow down or did your laptop run out of capacity? Run two k6 users against a loopback bookstore for twelve seconds. Compare the target's delay, measured response times and local machine counters on one timeline. No cloud account is required.

[Choose a monitoring source and copy its YAML](../../docs/monitoring-sources.md) for a workload or journey. Each example includes a check and any required permission.

## Run the experiment

Use the [MiniPerf CLI](https://miniperf.io/library/guide-install.html) on Linux. Download the [examples](https://miniperf.io/assets/miniperf-examples.zip) and unpack them. Check the [installation guide](installation.md) for k6 before the first run. Start the [fixture](../../examples/integrations/monitoring/server.mjs) in one terminal.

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

## Fail a run when queue lag exceeds one second

Try this in a fresh directory on Linux with Node.js 22.12 or later and `/usr/bin/printf`. Install the CLI with `npm install -g @maxoperf/miniperf`. For one-off use, substitute `npx @maxoperf/miniperf` for `miniperf`. This exercise replays one successful request and collects a new reading from a local command. You control the value so you can test the boundary without a queue or a vendor account.

Save the reusable monitor as `queue.yaml`.

```yaml
services:
  - module: monitoring
    replay: true   # Save the readings and checks for offline replay.
    command:
      - label: queue
        metric: lag
        unit: milliseconds
        # The fixture prints one number. MiniPerf passes each argument separately.
        command: [/usr/bin/printf, '%s', '${LAG_MS}']
        logging: true
    criteria:
      - source: queue  # Matches the label above.
        metric: lag
        above: 1s      # Exactly 1,000 ms is allowed.
```

Save the workload beside it as `run.yaml`. The process variable supplies a nonsecret test value. MiniPerf expands `${LAG_MS}` after combining the files. A separate workload can include the same monitor and supply a different value.

<!-- file: run.yaml -->
```yaml
includedConfigs: [queue.yaml]
settings:
  env:
    LAG_MS: '$QUEUE_LAG_MS'  # Bind from the terminal that launches MiniPerf.
execution:
  - executor: external-results-loader
    dataFile: input.jtl       # Replay the same successful request each time.
```

Review the included file first. The `command` grant authorizes **every** command monitor in this run. The commands below create a small JMeter CSV and three separate artifact directories. Run the final case in a shell that allows a nonzero exit so you can inspect the status.

```sh
printf '%s\n' 'timeStamp,elapsed,label,responseCode,responseMessage,success' \
  '1000,25,checkout,200,OK,true' > input.jtl
QUEUE_LAG_MS=999 miniperf -n --allow-monitor command -o settings.artifactsDir=under run.yaml
QUEUE_LAG_MS=1000 miniperf -n --allow-monitor command -o settings.artifactsDir=boundary run.yaml
QUEUE_LAG_MS=1001 miniperf -n --allow-monitor command -o settings.artifactsDir=breach run.yaml
echo "$?"
cat breach/monitor-queue-lag.csv
cat breach/miniperf-verdict.json
```

Expect exit 0 at 999 and 1,000 ms. At 1,001 ms, expect **exit 3** and a failed criterion for `queue.lag > 1s`. The CSV contains the measured value, and the verdict records `criterion_failed`. Both files matter. The request succeeded in every case. To fail on equality too, replace `above` with `atLeast`. Choose a new output directory for each rerun.

### Replay a failed check offline

Copy `breach/monitor-replay.json` into a clean directory. You only need the JSON file and MiniPerf. You can disconnect from the original target and leave the credentials unset.

```sh
miniperf monitor replay monitor-replay.json
echo "$?"
```

The same 1,001 ms observation still produces exit 3. The JSON report lists the criteria, how many observations were checked, and how many gaps the collector reported. A missing required reading also fails. To compare, replay `boundary/monitor-replay.json` from the original directory. Expect 0. No permission grant is necessary for replay.

The recording contains label names, thresholds, times and readings. Review those before sharing it. It excludes commands, connection settings and queries. A local agent can call `monitor_replay` with the workspace-relative path to get counts and the monitor exit code without receiving the individual measurements. A successful monitor replay says nothing about separate request assertions. Keep the original run verdict too.

### Switch to Prometheus

For a live workload, replace only the `command` list in `queue.yaml` with the following list at the same indentation. Keep the existing criterion. Use this example only if you have a local Prometheus endpoint exposing `queue_lag_seconds` with the indicated queue label.

```yaml
    prometheus:
      - label: queue
        metric: lag
        unit: seconds  # The query now returns seconds. The limit stays 1s.
        endpoint: http://127.0.0.1:9090
        query: 'queue_lag_seconds{queue="orders"}'
        reducer: max   # Check the slowest matching series.
        maxAge: 30s
        timeout: 2s
        logging: true
```

Remove the unused `settings.env` mapping from `run.yaml`. Run `miniperf -n -o settings.artifactsDir=orders run.yaml` to take an initial reading. The replay still uses saved request data, while the monitor queries **current** data. Include `queue.yaml` in a longer workload to observe repeated polls. Use a separate label and criterion for each queue if you need to identify which queue breached the limit.

An unauthenticated loopback query needs no monitor grant. For an authenticated Prometheus endpoint, use HTTPS and set `tokenEnv: PROM_READ_TOKEN` beside `query`. Provide the token through your process environment and authorize the reviewed destination with `--allow-monitor prometheus`. Keep secrets out of `settings.env`, arguments and queries because the effective workload is saved.

### Check two queues from one file

Suppose orders can wait one second but returns have a 500 ms limit. Save this template as `lag.yaml`. The Prometheus metric here reports **milliseconds**. Replace the metric name with one from your local Prometheus installation if needed. Keep the two braces around each parameter.

```yaml
monitorVersion: 1
parameters:
  queue: {type: identifier}            # Required for every instance.
  limit: {type: duration, default: 1s}
profiles:
  urgent: {limit: 500ms}              # Reuse a stricter threshold.
services:
  - module: monitoring
    prometheus:
      - label: queue
        metric: lag
        unit: milliseconds
        endpoint: http://127.0.0.1:9090
        query: 'lag_ms{queue="{{queue}}"}'
        logging: true
    criteria:
      - source: queue                 # MiniPerf prefixes both labels for you.
        metric: lag
        above: '{{limit}}'
```

Save this as `two.yaml` beside `lag.yaml` and the earlier `input.jtl`. The short replay takes one current measurement per queue. The two instances share a file and maintain independent verdicts.

<!-- file: two.yaml -->
```yaml
includedConfigs:
  - path: lag.yaml
    as: orders                        # Uses the default 1s limit.
    with: {queue: orders}
  - path: lag.yaml
    as: returns
    profile: urgent                   # Uses 500ms.
    with: {queue: {env: RETURN_QUEUE}}
execution:
  - executor: external-results-loader
    dataFile: input.jtl               # One successful request from the first exercise.
```

```sh
RETURN_QUEUE=refunds miniperf -n -o settings.artifactsDir=queues two.yaml
echo "$?"
ls queues/monitor-*.csv
```

At 1,000 ms for orders and 501 ms for refunds, only `returns.queue.lag` fails. Expect exit 3. Add `limit: 501ms` under the second `with` alongside `queue` and run with a fresh artifact directory. At the same readings both checks pass. An absent `RETURN_QUEUE` stops the run before either query.

Use parameters for nonsecret values only. Keep credential names such as `tokenEnv` in the template. See [monitor template fields](https://miniperf.io/library/ref-modules.html#monitor-templates) for value types and pinning.

### Handle spikes and missing readings

To tolerate brief spikes on a longer test, replace the criterion with this one. The example allows 12 seconds between successful observations, leaving room for the default 5s interval and collection time.

```yaml
    criteria:
      - source: queue
        metric: lag
        above: 1s
        for: 15s       # Matching observations must span at least 15 seconds.
        maxGap: 12s    # Also check the last observation at the end of the run.
        policy: stop   # Stop early and fail once triggered.
```

A reading at or below 1s resets a pending breach. Once triggered, a failure survives recovery. Checks require evidence by default, so a failed poll can trigger this rule even before 15 seconds.

A service with criteria takes one more reading of its signals after the workload, so an end-of-test check never judges a reading taken before it. ServerAgent cannot be polled, so MiniPerf waits for its next reading, at most 60 seconds. A final reading that does not arrive is a gap. Evidence age (`max-gap`) is measured to the end of the workload. An absent reading is named in the warning and the check as `timeout`, `stale`, `partial`, `missing` or `malformed` when the source says so. A replay reports the same cause. `monitor-results.json` in the artifacts directory lists the checks and, per signal source, the number of polls, failed polls and dropped polls. In the one-request exercise, a fresh zero gives two observations and exit 0. An empty Prometheus result, a stale zero or a truncated series gives zero observations, two gaps and exit 3. Replay the recording to verify the counts and exit code. Check the endpoint, query, units, clock and credential binding if the CSV has no numeric row.

Use `policy: warn` for an advisory check or `required: false` only when missing evidence is acceptable. See [monitoring sources and criteria](https://miniperf.io/library/ref-modules.html#monitoring-sources) for all ten adapters, supported query dialects and limits.

### Check whether the queue recovered

For a two-minute workload, replace the previous criterion with this one. Keep the Prometheus source polling every five seconds. Its `max` reducer takes the slowest queue replica at each poll. The criterion then averages those readings across the final 30 seconds.

```yaml
    criteria:
      - source: queue
        metric: lag
        above: 1s       # A mean of exactly one second passes.
        grace: 10s      # Ignore startup values after the first valid reading.
        window: 30s     # Keep readings in the last 30 seconds.
        reducer: mean
        when: end       # Let a temporary backlog clear before deciding.
        maxGap: 12s     # A stopped collector must not look like recovery.
```

If the last six readings are 2s, 2s, 0.5s, 0.5s, 0.5s and 0.5s, the mean is 1s and the test passes. Change either 2s reading to 3s and it fails. Remove `when: end` to check the rolling mean on **every** observation, including the first after startup. A partial window is enough. Add `for: 15s` in that mode to require a sustained breach.

A failed required poll still fails the check during startup. An empty final window also fails. To check a saved configuration without polling, use the local MCP tool `project_validate`. It returns built-in source types, counts and the number of criteria. Review private queries and commands in your editor.

### Share connections and derive a signal

A monitor include can declare `connections` once and refer to them by name. A row adds fields to the connection and never overrides one; an unknown name or an overridden field stops the run before load. A top-level `derived` list combines two polled signals of the include with `op: ratio`, `difference` or `sum`. `difference` and `sum` need matching units, a `ratio` is unitless, and a derived signal can carry criteria like any other. A zero divisor or a missing input is a gap, never a value.

```yaml
monitor-version: 1
parameters:
  queue: {type: identifier}
connections:
  store: {endpoint: 'http://127.0.0.1:9090', tokenEnv: STORE_TOKEN}
services:
  - module: monitoring
    prometheus:
      - {connection: store, query: 'in{queue="{{queue}}"}', label: queue, metric: inflow, unit: count}
      - {connection: store, query: 'out{queue="{{queue}}"}', label: queue, metric: outflow, unit: count}
    criteria:
      - {source: queue, metric: backlog, above: 5}
derived:
  - label: queue
    metric: backlog
    op: difference
    of: [{source: queue, metric: inflow}, {source: queue, metric: outflow}]
```

### Judge a workspace APM query on MaxoPerf

With `provisioning: maxoperf`, a monitoring service can reference a connection of your MaxoPerf workspace and one of its queries instead of holding credentials. MiniPerf attaches the connection to the saved test, writes one end-of-run `failureCriteria` row per criterion and does not upload the reference. Each reference needs a numeric `above`, `below`, `at-least` or `at-most` criterion with `when: end`. MaxoPerf resolves the pair against the run's own workspace at admission. Local runs reject `workspace`. If the test already has attachments this upload would replace, MiniPerf stops and names the connection.

```yaml
services:
  - module: monitoring
    workspace:
      - label: api
        metric: p95
        integration: wapm-0123456789
        query: {key: latency, preset: latency_p95, service: checkout}
    criteria:
      - {source: api, metric: p95, above: 800, when: end}
```

## Check a queue from a journey

A [journey project](../../docs/journeys.md) takes the same sources under `monitors`. No `module` or `services` wrapper is needed. The run exits 3 when a check fails, even if every request passed.

<!-- file: shop.yaml -->
```yaml
scenarios:
  shop:
    steps:
      - request: 'http://127.0.0.1:8789/books'
execution:
  - {scenario: shop, executor: http}
monitors:
  prometheus:
    - label: queue
      metric: lag
      unit: seconds
      endpoint: http://127.0.0.1:9090
      query: queue_lag_seconds    # One series per queue label.
      reducer: each               # Judge every queue on its own.
  criteria:
    - {source: queue, metric: lag, above: 1s}
```

```sh
miniperf run shop.yaml --frozen --output results
```

Sources are polled once before the first request, on their interval, and once after the last user finishes. `results/monitor-results.json` lists each check and, per source, the number of polls, failed polls and dropped polls. Three failed polls in a row print a **Collector alert**. Command, SSH, credential-bound and plugin monitors need `--allow-monitor KIND`. In a distributed run only worker 0 polls. If that worker is lost, treat the run as failed.

To share a check between projects, list monitor template files. They must live inside the project directory, so bundles carry them.

```yaml
monitors:
  include:
    - {path: lag.yaml, as: orders, with: {queue: orders}}
    - {path: lag.yaml, as: returns, with: {queue: {env: RETURN_QUEUE}}, profile: urgent}
```

### Judge each series

`reducer: each` works with Prometheus, Mimir, Loki, command and SSH sources. A command prints a JSON object such as `{"orders": 0.4, "returns": 1.2}`. Each series keeps its own window and `for` duration, and appears as `lag{orders}` or `lag{queue=orders}`. A series that was reporting and then disappears is missing evidence. One signal is limited to 100 series. Other reducers combine the series into one number first. To group by a label, group in the query, for example `max by (queue) (queue_lag_seconds)`.

### Reach a host through a bastion

```yaml
monitors:
  ssh:
    - label: db
      metric: connections
      host: 10.0.0.5
      user: reader
      knownHosts: /home/me/keys/known_hosts    # Pins the bastion and the target.
      identity: /home/me/keys/reader
      bastion: {host: jump.example.com}        # user, port, identity and knownHosts may differ.
      command: [/usr/local/bin/connections]
  criteria:
    - {source: db, metric: connections, above: 200}
```

Both host keys are checked strictly and nothing is learned on first use. The bastion needs TCP forwarding to the target. The target needs `/bin/cat`, which holds the shared connection open.

## Monitor a real target

Start with one [Graphite series](../../docs/monitoring-graphite.md) whose units and source you know. Change the address, label and metrics together. Use a reachable read-only endpoint. Graphite reports the last non-null reading in the selected window. Check its freshness separately. Use the [ServerAgent guide](../../docs/monitoring-server-agent.md) for a TCP peer on a trusted network. Confirm the peer's units before setting any limit.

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

### Read all nine local counters

| Counter | Unit | Scope |
| --- | --- | --- |
| cpu | Percent | Non-idle CPU time across visible cores since the last reading |
| mem | Percent | Memory used relative to a smaller readable cgroup v2 limit, otherwise system memory |
| disk-space | Percent | Space unavailable on the filesystem holding the artifacts |
| engine-loop | Ratio | Node event loop utilization since the last measurement |
| bytes-recv, bytes-sent | Bytes per second | All visible Linux network interfaces, including loopback |
| disk-read, disk-write | Bytes per second | Linux block devices listed under /sys/block |
| conn-all | Count | TCP, UDP and Unix socket entries, including listeners |

Local values include unrelated machine activity. Use one local entry with the metrics you need. Multiple local entries merge their settings and later fields win. Keep a positive interval and allow time for engine checks between samples. Rate counters require readable Linux system files. Remove the last three rows of metrics on other platforms. CSV headers use sorted metric names and timestamps round to the nearest second.

### Rehearse a missing signal

Stop the fixture with Ctrl+C. Start `node peer.mjs --disconnect`, then repeat the command in a fresh directory with the example files. The peer sends one reading and closes. Expect exit code 1 and **ServerAgent disconnected during monitoring**, even when every HTTP request passed. Stop the fixture when finished.

A failed Graphite poll instead clears cached measurements, emits a warning and retries at the next interval. A quiet TCP subscription can remain open without new samples. Check the last observation time for each source before comparing values. For external health reporting, see the [service and reporter settings](../../docs/services.md).
