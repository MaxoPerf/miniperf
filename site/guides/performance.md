# Measure API and browser performance with MiniPerf

Start with one question. Can the catalog serve five correct lookups per second while a reader reserves a book? Measure the API alone, check the browser alone, then run them together. Keep the results in separate directories so you can tell which experience changed.

Use Node.js 22.12 or later and the MiniPerf CLI. Unpack the examples and work in the directory containing `examples`. These commands target a [local library fixture](../../examples/api/journey/server.mjs). Only generate load against a system you have permission to test. Agree on a traffic ceiling, a stop condition and a recovery window before moving beyond the fixture.

## Establish a baseline

In one terminal, start the server and leave it running.

```sh
node examples/api/journey/server.mjs
```

In a second terminal, check the path and sample data with [datasets.yaml](../../examples/api/journey/datasets.yaml).

The file [`datasets.yaml`](../../examples/api/journey/datasets.yaml):

<!-- file: examples/api/journey/datasets.yaml -->
```yaml
# Give each visit a distinct ticket
# Three reader rows supply Ada, Sam and Lee. The visits generator builds a ticket
# from row.id with unique-per-iteration allocation. The request sends both values
# in separate headers.
version: 1
config:
  origin: http://127.0.0.1:41417
datasets:
  readers:
    rows: [{name: Ada}, {name: Sam}, {name: Lee}]
  visits:
    allocation: unique-per-iteration
    generate:
      ticket: "visit-${row.id}"
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
scenarios:
  catalog:
    steps:
      - request:
          url: ${config.origin}/api/books
          headers:
            X-Reader: ${data.readers.name}
            X-Ticket: ${data.visits.ticket}
          status: 200
```

```sh
miniperf run examples/api/journey/datasets.yaml --json
```

Look for three users, six completed visits and zero failures. If you see HTTP 401 on a custom request, check the `X-Reader` header. The library requires it on `/api/books`.

Save the following as `catalog.yaml`. The two checks catch a rejected request and a successful response missing the expected book.

<!-- file: catalog.yaml -->
```yaml
# Stagger four users and cap the scenario at five starts per second.
version: 1
headers:
  X-Reader: "reader-${user.id}"
execution:
  - scenario: catalog
    concurrency: 4
    rampUp: 2s
    holdFor: 10s
    arrivalRate: 5
scenarios:
  catalog:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          status: 200
          assert: {contains: '"id":17'}
```

```sh
miniperf plan catalog.yaml --explain
miniperf compile catalog.yaml
miniperf run catalog.yaml --frozen --output baseline --json
miniperf inspect baseline --tier=request --plain
```

The plan admits new iterations for 12 seconds. At five starts per second, the target is about 60 visits. This example makes one request per visit. A verified loopback run completed 60 requests with zero known failures. Your counts and timings can differ. The deadline lets in-flight work finish.

For a comparison, run a warm-up first. Repeat the measured run in fresh directories such as `baseline-2` and `baseline-3`. Record the source revision, target build, data, browser versions, machine and cache state. Keep those conditions fixed while changing one variable. Increase the sample size before drawing conclusions about rare slow requests.

## Choose a load profile

**Concurrency** limits how many virtual users can work at once per selected browser. Without a rate limit, each available user can start another visit as soon as the previous one finishes. **Arrival rate** limits starts per second across the execution. A visit with three API calls can produce three requests from one start.

At five starts per second and an average visit lasting 0.8 seconds, roughly four users will be busy on average. Four leaves little room for slower visits. If completions fall short, check whether users are occupied before increasing the requested rate.

Replace the execution block in a copy of `catalog.yaml` for each trial. Keep `scenario: catalog`. Recompile each edited file and choose a new output directory.

```sh
cp catalog.yaml paired.yaml
```

| Experiment | Settings for the execution | What to compare |
| --- | --- | --- |
| Fixed work | `concurrency: 2`, `iterations: 10` | Expect 20 visits. Check correctness before timing. |
| Ramp | `concurrency: 4`, `rampUp: 10s`, `holdFor: 30s`, `arrivalRate: 5` | Compare startup with the steady period. The ramp staggers users. |
| Stress | Hold four users for 30 seconds. Try separate runs at 5, 10 and 15 starts/s. | Stop increasing load when your agreed error or latency limit is crossed. Check recovery at the original rate. |
| Spike | Omit the ramp. Increase `arrivalRate` from 5 to 15 for a separate 10-second run, then repeat the baseline. | Compare the short burst and recovery with the baseline. |
| Soak | `concurrency: 4`, `holdFor: 30m`, `arrivalRate: 2` | Compare equal windows near the start and end for rising latency, failed checks and declining throughput. |

Use `duration` for total time including the ramp, or `holdFor` for time after it. An explicit `iterations` caps each user even if time remains. Omit it for an uninterrupted timed test. Include a time or iteration budget on every experiment.

## Reproduce independent HTTP ramps locally

A migrated test can start one user on **each** worker at the same time. To model two workers on one laptop, replace the entire execution block of `catalog.yaml` with the following. Save it as `paired.yaml`. Keep the library server, headers and scenario from above.

```yaml
execution:
  - executor: http
    scenario: catalog
    concurrency: 4  # Four users total, two on each worker.
    rampUp: 4s
    rampWorkers: 2  # Stagger the users independently on each worker.
    iterations: 1  # Each user requests the catalog once.
```

```sh
miniperf plan paired.yaml --explain
miniperf compile paired.yaml
miniperf run paired.yaml --frozen --output paired --json
miniperf inspect paired --tier=request --plain
```

Expect four requests. Two users start together at release and the second pair starts about two seconds later. Remove `rampWorkers` and recompile to see one user start each second instead. The setting controls timing. It does not create cloud workers or start extra CLI processes.

Use `rampWorkers` or `ramp-workers` with a positive ramp on the built-in HTTP executor. Choose a worker count from one through the total concurrency. Leave out `arrivalRate`, `initialConcurrency`, browser selections and native engine drivers. For a managed run choose the same number of workers as the project specifies.

## Resize without restarting

The [resize example](../../examples/api/journey/resize.yaml) reserves four users, starts two and shares eight starts per second for one minute. Use an interactive terminal.

The file [`resize.yaml`](../../examples/api/journey/resize.yaml):

<!-- file: examples/api/journey/resize.yaml -->
```yaml
# Start small and change concurrency during a timed test
# The catalog execution reserves four users, starts two and shares eight iteration
# starts per second across the execution. The hold lasts one minute. X-Reader
# identifies the user.
version: 1
headers:
  X-Reader: "reader-${user.id}"
execution:
  - scenario: catalog
    concurrency: 4
    initialConcurrency: 2
    holdFor: 1m
    arrivalRate: 8
scenarios:
  catalog:
    steps:
      - request:
          url: http://127.0.0.1:41417/api/books
          label: List books
```

```sh
miniperf plan examples/api/journey/resize.yaml --explain
miniperf run examples/api/journey/resize.yaml --output resize-results
```

1. Press **c**, enter **4**, press **Enter** and confirm with **y**. Watch target, active and draining counts separately.
2. Try **1**, then **0**. Zero drains active sessions. Return to **2** before the deadline to bring up fresh sessions.
3. Press **s** and confirm to stop admitting work permanently.

The rate limit remains eight starts per second. Adding users may leave throughput unchanged when the existing users can already meet that rate. Use `initialConcurrency` on a timed journey without `iterations`. Surviving users retain session state. Replacements get new IDs, so budget additional data rows.

## Feed identities from CSV

Copy [datasets.yaml](../../examples/api/journey/datasets.yaml) to `examples/api/journey/csv-readers.yaml` beside [cities.csv](../../examples/api/journey/cities.csv). Replace only the `datasets` section.

```sh
cp examples/api/journey/datasets.yaml examples/api/journey/csv-readers.yaml
```

```yaml
# Read named columns from the CSV using the declared dataset binding.
datasets:
  readers:
    file: cities.csv
  visits:
    allocation: unique-per-iteration
    generate:
      ticket: "visit-${row.id}"
```

```sh
miniperf compile examples/api/journey/csv-readers.yaml
miniperf run examples/api/journey/csv-readers.yaml --frozen --json
```

The header row provides the field name for `${data.readers.name}`. Users 1, 2 and 3 keep Oslo, Rome and Paris across two visits. The separate ticket generator produces six distinct tickets. Recompile after changing the CSV.

For fixed workloads, supply one row per user by default or one per visit with `unique-per-iteration`. Timed workloads draw rows as sessions or visits begin. Each distributed worker can exhaust its own share. Choose `exhaustion: reuse` only if concurrent use of the same identity is safe.

## Measure browser capacity separately

With Chrome installed, run the [reservation journey](../../examples/api/journey/browsers.yaml). Then plan a second browser matrix.

The file [`browsers.yaml`](../../examples/api/journey/browsers.yaml):

<!-- file: examples/api/journey/browsers.yaml -->
```yaml
# Set a Firefox viewport for a reservation
# The project selects Firefox. The library scenario supplies a 720 by 800 viewport,
# opens /record and clicks #reserve. The assertion tries the status ID before the
# output selector.
version: 1
browser: firefox
scenarios:
  library:
    browser:
      viewport: {width: 720, height: 800}
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf run examples/api/journey/browsers.yaml --browsers chrome --output browser-alone --json
miniperf plan examples/api/journey/browsers.yaml --browsers chromium,firefox
```

Install compatible Chromium and Firefox builds before executing that matrix. Three users per browser would mean six sessions. Check the load generator’s CPU and memory before adding sessions. Browser startup, rendering and waits contribute to user-visible time.

For the combined experiment, repeat the catalog baseline with `--output combined-api`. In another terminal during its hold, repeat the Chrome run with `--output combined-browser`. Compare request latency against the API baseline and transaction time against the browser-only run. Repeat the comparison with a longer hold and multiple browser visits before calling it a regression. Both workloads share the same machine in this exercise.

## Check a distributed plan

Preview the dataset project and review the manifest before packaging it.

```sh
miniperf compile examples/api/journey/datasets.yaml
miniperf project pack examples/api/journey/datasets.yaml --json
```

Replace `REVISION` with the full reviewed `revision` from that output.

```sh
miniperf project pack examples/api/journey/datasets.yaml --revision REVISION --output readers.json
miniperf project inspect readers.json --revision REVISION --frozen --json
```

Expect `plan.users` and `plan.maxWorkers` to equal 3. This is an offline capacity check. Two workers split three users and six visits between them. Running two complete local commands independently would double the workload. Timed managed partitions need a shared start time to divide the rate, ramp and deadline. Replace loopback destinations with an authorized reachable target or approved tunnel before cloud execution, then compile and review the new revision.

For shared state, try [the handoff journey](../../examples/api/journey/shared-workers.yaml) and [its SDK supervisor](../../examples/api/journey/shared-workers.mjs) on Unix with the matching package installed locally.

```sh
node examples/api/journey/shared-workers.mjs
```

The supervisor compares one local worker with two coordinated partitions in the same process. Expect `localCompleted: 2` and `completedByWorker: [1, 1]`. The queue and barrier need a common coordinator. Keep shared journeys on one worker unless both the inspected plan and the deployment support coordinated workers.

## Turn results into a decision

A status or body assertion checks an individual response. A threshold evaluates a population over time. Start with all outcomes so slow failures stay visible. A transaction measures a journey iteration, a step measures an action and a request measures an individual exchange. Compare the same tier across runs.

```sh
miniperf inspect baseline
miniperf inspect baseline --tier=request --filter=failed_assertion --plain
miniperf project report baseline --output baseline.json --json
```

In the dashboard press **t** for the tier, **f** for the outcome and **w** for the window. Press **a** to compare all samples with passes. The export preserves counts and timing histograms. Use the complete report for a CI threshold. Keep the original run exit status as a separate check.

This illustrative gate requires at least 55 measured requests, all passing, and a request p95 of at most 100 ms. Choose limits appropriate to your service and test duration. Missing measurements fail the gate.

```sh
node -e '
const r = require("./baseline.json").request
console.log(r)
if (!Number.isInteger(r.count) || r.count < 55 || r.passed !== r.count ||
    !Number.isFinite(r.p95Ms) || r.p95Ms > 100) process.exitCode = 1
'
```

If the gate fails, check `failedAssertion` and `failedErrorCode`, then compare counts and latency. A low count with no failures can mean the target rate exceeded available capacity. Keep the result directories for inspection and stop the fixture with Ctrl+C.

To compare the scheduler across source revisions, use the [native HTTP benchmark](../../docs/journey-benchmark.md). It starts its own loopback server. A saturated point means the runner admitted fewer than 95% of the requested starts on that machine.
