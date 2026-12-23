# Control a timed journey
<!-- navigation {"short":"Control a timed journey","group":"load"} -->

Set a ceiling on iteration starts, then change the number of readers while the Books server is running.

## Schedule local load

```yaml
execution:
  - scenario: catalog
    concurrency: 4
    rampUp: 2s
    holdFor: 10s
    arrivalRate: 5
scenarios:
  catalog:
    steps:
      - request: {url: http://127.0.0.1:41417/record, status: 200}
```

Use camelCase for new native journeys. MiniPerf accepts both spellings in the execution block. Pick one spelling per option, even when the values agree.

| Preferred | Also accepted | Meaning |
| --- | --- | --- |
| `rampUp` | `ramp-up` | Time to bring users online |
| `rampWorkers` | `ramp-workers` | Number of independent ramps for the built-in HTTP executor |
| `holdFor` | `hold-for` | Time after the ramp |
| `arrivalRate` | `arrival-rate` | Iteration starts per second |
| `initialConcurrency` | `initial-concurrency` | Starting users per browser |

Keep third-party executor files in their original syntax. For generated load tests, see the [workload controls](../../docs/live-control.md). Renaming a key changes the source hash, so recompile before frozen replay.

The scheduler staggers users over two seconds and admits new iterations for a total of twelve seconds. Use `duration` for a total that includes ramp-up. An explicit `iterations` caps each user's work even if time remains. The rate limits iteration starts across all users and browsers in this execution within one run, on [any number of cores](#run-on-several-cores). Slow iterations can lower throughput. The deadline lets work already in progress finish. For multiple managed workers, [set one release time](../../docs/journey-internals.md#time-a-distributed-run) so the partitions share the rate, ramp and deadline.

To preserve a per-worker start schedule, use `executor: http` with `rampUp` and `rampWorkers`. With four users and two workers, each worker starts one user at release and one halfway through the ramp. Locally the same CLI can reproduce both schedules. Omit the option for one evenly staggered ramp across all users. The worker count must fit within concurrency and match the actual managed placement. Do not combine independent ramps with a native driver, browser selection, arrival rate or live resizing. Planning checks both arms of every branch. A `forEach` over page elements needs a browser even when its body only checks variables. Remove `rampWorkers` for that journey or iterate over an array of API data instead.

When migrating a repeat limit from Apiritif, combine `rampUp: 4s`, `rampWorkers: 2`, `iterations: 3` and `duration: 4s` with four users. Each user gets one initial visit even if a timer fires late. Repeat visits must start before the deadline. Draining, cancellation, an expired managed release or a pause through the deadline prevents new visits.

To compare admission rates and resource use across source revisions, run the [native HTTP journey benchmark](../../docs/journey-benchmark.md).

### Resize a timed journey

Start the [library server](../../examples/api/journey/server.mjs), then open the [resize example](../../examples/api/journey/resize.yaml) in a second terminal.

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
miniperf run examples/api/journey/resize.yaml
```

The example starts two users, reserves four and shares eight iteration starts per second across the execution. To change it while running, press **c**, type **4**, press **Enter** and confirm with **y**. Try **1**, **0** and then **2**. Zero drains the current sessions. You can grow again before the original deadline. **s** permanently closes admissions after confirmation.

Set `initialConcurrency` between one and `concurrency` on an execution with `duration` or `holdFor`. Omit `iterations`. Both counts apply per browser, so two starting users and four reserved users on each of two browsers start four sessions with room for eight. The control panel takes the total across browsers on the selected runner. Without `initialConcurrency`, the full configured concurrency starts as before and the journey offers pause, resume and stop.

Watch the target, active count and draining count separately. A slow request can stay active after the command times out. After 30 seconds MiniPerf [cancels the retired user's work](../../docs/journey-internals.md#drain-grace). Refresh the observations before adjusting again. Surviving users retain their cookies, browser context, per-user variables and data. A replacement starts with a new user ID and a fresh session. It also takes its own `unique-per-user` record, so size the data set for replacements as well as for the reserved users. Without a free record the replacement fails and the resize receipt is `partial`. A user that fails stops alone, as in a journey without `initialConcurrency`: the others keep running, the failed slot stays empty, the active count and receipts show the loss, and the run fails when it ends. A later resize fills its target from reserved slots that have not failed. It never restarts a failed user, and its receipt is `partial` when too few healthy slots remain. The run ends early only when no user is left running. The [SDK control guide](../../docs/journey-internals.md#resize-a-journey-from-the-sdk) covers receipts and worker limits.

## Run on several cores

`miniperf run` splits the virtual users of a local HTTP journey over worker threads. The run still writes one set of results and gives one verdict, one live view and one set of controls.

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
miniperf run examples/api/journey/datasets.yaml --cores 2
```

The summary ends with `Cores: 2`, and `--json` has `"cores": 2`. `N` is 1 to 64 and at most the number of users of the smallest execution, so that no thread is empty. With fewer users the run fails before any traffic with `Cannot use 4 cores: scenario catalog has 3 users.`

Without the option the CLI uses `auto`, which is one less than the available CPU cores, at most 8, with at least 32 users per thread. Below 64 users that is one core. `runJourney` in the SDK uses one core unless you pass `cores`. Start with `auto`. Raise the number only while requests per second still rise, and keep a core free for the process that writes the results.

Totals, user ids and dataset rows are the same on any number of cores, and the arrival rate is shared between them. After a pause that is longer than the time between two arrivals, each user waits for the next arrival, while on one core the first user starts at once. In a timed run with `unique-per-iteration`, each core has its own share of the rows, so a faster core can run out first. A slow output or a busy machine makes users wait rather than lose samples. If a thread stops, the run fails with `A worker stopped unexpectedly (code N). Results are incomplete.` A thread that sends nothing for about 30 seconds ends it with `A worker stopped responding. Results are incomplete.` The samples already received stay readable with `miniperf inspect`.

### When a run stays on one core

`auto` then uses one core and the summary says why, for example `Cores: 1 (shared variables)`. An explicit `--cores 2` fails before any traffic with `Cannot use 2 cores: this journey uses shared variables. Remove --cores or the shared variables.` This applies to:

- browser or mixed scenarios and native drivers
- `judge` steps and any AI step, assertion or condition, also a compiled one
- hooks in the journey or from a plugin
- `tools`, `mcp`, shared variables and shared steps
- `initialConcurrency` and `rampWorkers`
- debugging, breakpoints and failed-exchange capture

A scheduler plugin also keeps `auto` on one core, because a scheduler that ignores its `partition` would multiply the load. Check the scheduler, then pass a number. Managed runs keep one core and refuse `--cores` above 1. Native executors such as JMeter, k6, Gatling, Locust and Selenium manage their own threads, and `--cores` is a known gap for all of them and for Playwright.

## Pause one scenario locally

Run `miniperf run project.yaml` in an interactive terminal. Choose a journey with multiple iterations or a duration so there is time to pause it. Press **c** to open controls, then **t** to select the execution row. Check the actor, scenario and revision before confirming.

| Key | What happens after you press **y** |
| --- | --- |
| **p** | Pause new iterations. Requests in progress finish. |
| **r** | Resume admissions within the original time limit. |
| **s** | Drain this row and permanently stop its admissions. Other rows continue. |

Press **n** to discard the preview or **Esc** to close the panel. Wait for the applied receipt and current state. Pausing never extends the test duration. If two rows share a scenario name, select by actor ID. Plain output and JSON runs support the [local control socket](../../docs/journey-internals.md#pause-resume-and-drain).

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
