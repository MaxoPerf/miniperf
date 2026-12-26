# Set users, ramp-up and rate
<!-- navigation {"group":"load"} -->

Set a ceiling on iteration starts, then change the number of readers while the Books server is running.

## Schedule local load

The request below targets the [library server](../../examples/api/journey/server.mjs) on port 41417.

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

The scheduler staggers users over two seconds and admits new iterations for a total of twelve seconds. Use `duration` for a total that includes ramp-up. An explicit `iterations` caps each user's work even if time remains. The rate limits iteration starts across all users and browsers in this execution within one run, on [any number of cores](#run-on-several-cores). Slow iterations can lower throughput. The deadline lets work already in progress finish. For multiple managed workers, [set one release time](coordinate-workers.md#time-a-distributed-run) so the partitions share the rate, ramp and deadline.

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

#### Users on several cores and during a ramp

`initialConcurrency` set equal to `concurrency` makes a run whose users can be changed and whose load is that of the same run without it: every user starts as before, on any number of `--cores`, and nothing changes until a command comes. Use it when a platform or a person may change the users while the run goes.

- **Several cores.** Pause, resume, stop and users reach every thread. A new number of users is the total for the execution. MiniPerf splits it over the threads in the order that it fills the pool at the start, so the totals in the receipt (`target`, `active`, `draining`, `vus-max`) are those of the whole run. A thread that has no user after a decrease stays, so a later increase reaches it, also after a decrease to zero. The receipt is `applied` only when every thread applied its share. A number above `concurrency` times the browsers is refused, never clipped. While the run is paused, a number above the present one is refused in every thread.
- **A command during the ramp.** The ramp stays as written. A command changes the number of users that may exist, and the ramp still decides when each of them starts: a user that a decrease took away before its turn does not start, and one that an increase gives back, or adds, waits for its own place on the ramp, so the load never runs ahead of the ramp. Users that still wait for their place count as present, so the receipt of an increase is `applied` at once and `active` rises as the ramp reaches them. After the ramp the number is the one that you set.
- **Control socket.** On a platform run the control actors belong to the runner of the assignment, on any number of cores.

Watch the target, active count and draining count separately. A slow request can stay active after the command times out. After 30 seconds MiniPerf [cancels the retired user's work](#drain-grace). Refresh the observations before adjusting again. Surviving users retain their cookies, browser context, per-user variables and data. A replacement starts with a new user ID and a fresh session. It also takes its own `unique-per-user` record, so size the data set for replacements as well as for the reserved users. Without a free record the replacement fails and the resize receipt is `partial`. A user that fails stops alone, as in a journey without `initialConcurrency`: the others keep running, the failed slot stays empty, the active count and receipts show the loss, and the run fails when it ends. A later resize fills its target from reserved slots that have not failed. It never restarts a failed user, and its receipt is `partial` when too few healthy slots remain. The run ends early only when no user is left running. The [SDK control guide](#resize-a-journey-from-the-sdk) covers receipts and worker limits.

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
- `rampWorkers`
- debugging and breakpoints

Failed-exchange capture works on several cores: each thread keeps the first and the last few exchanges of every error and the one process that writes merges them into the same file.

A scheduler plugin also keeps `auto` on one core, because a scheduler that ignores its `partition` would multiply the load. Check the scheduler, then pass a number. Managed runs keep one core and refuse `--cores` above 1. Native executors such as JMeter, k6, Gatling, Locust and Selenium manage their own threads, and `--cores` is a known gap for all of them and for Playwright.

## Pause one scenario locally

Run `miniperf run project.yaml` in an interactive terminal. Choose a journey with multiple iterations or a duration so there is time to pause it. Press **c** to open controls, then **t** to select the execution row. Check the actor, scenario and revision before confirming.

| Key | What happens after you press **y** |
| --- | --- |
| **p** | Pause new iterations. Requests in progress finish. |
| **r** | Resume admissions within the original time limit. |
| **s** | Drain this row and permanently stop its admissions. Other rows continue. |

Press **n** to discard the preview or **Esc** to close the panel. Wait for the applied receipt and current state. Pausing never extends the test duration. If two rows share a scenario name, select by actor ID. Plain output and JSON runs support the [local control socket](#pause-resume-and-drain).

## Resize a journey from the SDK

The project 1.2.0 schema adds `initialConcurrency` to file version 1. The planner checks that it fits the reserved capacity and that a duration bounds the session. Use a matching CLI and SDK. Older engines reject the new field. See [the executable example](../../examples/api/journey/resize.yaml).

Use the [registry setup below](#pause-resume-and-drain). After discovering the execution row, pass its actor ID and the desired total to this function.

```js
async function resize(controls, actorId, target) {
  await controls.refreshRevisions()
  await controls.refreshSnapshots()
  const row = controls.targets().find(t => t.actorId === actorId)
  if (!row?.capabilities.some(c => c.kind === 'concurrency') ||
      row.revision === undefined || row.observationError) throw Error('Cannot resize')
  return controls.command(actorId, {
    kind: 'concurrency', target, unit: 'virtual-users', deadlineMs: 3000,
    runId: row.runId, sessionId: row.sessionId, correlationId: crypto.randomUUID(),
    previousRevision: row.revision, revision: row.revision + 1,
    selector: { runnerId: row.runnerId, scenarioId: row.scenarioId }
  })
}
```

Each worker owns a fixed subset of the globally numbered user slots. The scheduler fills browser slots in rounds. A worker can start with zero sessions and still own reserved capacity. Check the observed `vus-max` on that worker. The shared ramp, arrival budget and run deadline continue through changes. Resume before requesting an increase while paused.

A shrink closes only the retiring users' next admissions. It waits for their iteration hooks, browsers and tools to finish, up to the [drain grace](#drain-grace). A timed-out acknowledgement leaves the requested target in place. Poll `refreshSnapshots()` and compare `active`, `target` and `draining`. An applied resize means the requested number entered their sessions and retirements finished. Check the result stream for completed work. The final user count on a resizable row includes all started sessions, including replacements.

MaxoPerf must admit the full reserved capacity. The native worker registry supports partitioned targets. The hosted control panel needs its own release qualification before exposing resizing.

## Pause, resume and drain

To stop an entire managed CLI run gracefully, send its process one SIGINT. This closes admission across all scenarios, including users waiting for a ramp slot, arrival interval or resume. An admitted iteration can still send requests, run its remaining steps and finish cleanup within the [drain grace](#drain-grace). Wait for process exit before collecting the final samples. A successful drained run reports `"drained":true` in JSON. The completed count includes only finished iterations. A step failure still fails the run.

Allow your supervisor at least the drain grace plus cleanup time before it kills the process. A second SIGINT or a SIGTERM cancels work in flight. Without a managed assignment the first SIGINT still cancels immediately. You can exercise both admission and result flushing with `node --test test/journey-control.test.mjs` after building.

In the Node SDK, pass separate signals to `runJourney` to decide when to drain and when to cancel. The caller owns both timers. Supply a reviewed project and a fresh output directory.

```js
import {runJourney} from '@maxoperf/miniperf';

const drain = new AbortController();
const cancel = new AbortController();
const deadline = setTimeout(() => drain.abort(), 60_000);
const escalation = setTimeout(() => cancel.abort(), 90_000);
try {
  const result = await runJourney('./miniperf.yaml', {
    directory: './results/run-1', frozen: true,
    signal: cancel.signal, drainSignal: drain.signal
  });
  console.log(result.completed, result.drained ?? false);
} finally {
  clearTimeout(deadline);
  clearTimeout(escalation);
}
```

For a single scenario, use a scoped control command. Other scenarios keep running.

For a local CLI run, give the child process `MINIPERF_CONTROL_RUN_ID` (a fresh UUID), `MINIPERF_CONTROL_SOCKET` and `MINIPERF_CONTROL_TOKEN`. Leave the managed assignment variables unset. The runner ID is `local`. Each execution row gets a unique actor ID, including repeated scenarios. Query targets at runtime. The terminal and socket use the same registry, so refresh after a competing revision. A controller needs no MaxoPerf account. Keep the token and socket private.

An SDK caller can pass a registry directly to `runJourney`. Use a fresh registry per run. This example drains one selected row after your application calls `stopRow` with its discovered actor ID.

```js
import { randomUUID } from 'node:crypto'
import { ActiveControlRegistry, runJourney } from '@maxoperf/miniperf'

const controls = new ActiveControlRegistry({ runId: randomUUID(), sessionId: randomUUID() })
const run = runJourney('project.yaml', {
  signal: AbortSignal.timeout(60000), directory: './results', controls
})
async function stopRow(actorId) {
  await controls.refreshRevisions()
  const row = controls.targets().find(t => t.actorId === actorId)
  if (!row || row.revision === undefined) throw Error('Row unavailable')
  const receipt = await controls.command(actorId, {
    kind: 'stop', runId: row.runId, sessionId: row.sessionId,
    selector: { runnerId: row.runnerId, scenarioId: row.scenarioId },
    previousRevision: row.revision, revision: row.revision + 1,
    correlationId: randomUUID()
  })
  if (receipt.status !== 'applied') throw Error(receipt.reason || receipt.status)
}
// Connect your action handler to stopRow while the run is active.
await run
```

See [the SDK and socket tests](https://github.com/MaxoPerf/miniperf/blob/79b46ec95091cfe75df75142fbcfe648dba1ba1a/test/journey-control.test.mjs) for two execution rows sharing one name, duplicate commands and stale revisions.

On a managed CLI run, supply `MINIPERF_CONTROL_SOCKET` and `MINIPERF_CONTROL_TOKEN` through the worker launcher. Use an absolute, unused socket path inside a private directory owned by the worker and a fresh random token of at least 16 bytes. Keep the token out of YAML and logs. The CLI removes the control token from its environment before creating providers. Treat any extension running in the worker as trusted code.

Send one newline-terminated JSON request per connection. Start with `{"id":"probe","token":"REPLACE_LOCALLY","op":"targets"}`. Wait for the assigned scenario to appear. Bind the command to the returned actor, registration, session, worker and scenario. For a target at revision zero, the first pause request looks like this before serialization.

```js
const request = {
  id: crypto.randomUUID(), token, op: 'command',
  actorId: target.actorId, registrationId: target.registrationId,
  command: {
    kind: 'pause', correlationId: crypto.randomUUID(),
    runId: target.runId, sessionId: target.sessionId,
    selector: { runnerId: target.runnerId, scenarioId: target.scenarioId },
    previousRevision: 0, revision: 1
  }
};
```

Check the receipt status and observed state. For an ambiguous response, retry the same command with the original correlation ID while the registration remains active. Refresh the target before issuing a new command. A stale revision or foreign worker cannot change admission.

- `pause` holds new iterations. Active requests and hooks continue. A duration budget continues to elapse.
- `resume` releases admission under the original pacing limits.
- `stop` closes admission for this scenario and drains active iterations, up to the [drain grace](#drain-grace). A stopped scenario cannot resume. Other scenarios continue.

### Drain grace

A user that is stopped, drained or removed by a resize has 30 seconds to finish its iteration. SDK callers can change this with `drainGraceMs`. Past the grace, MiniPerf cancels that user's own HTTP requests, browser and tool calls, records the remaining steps as `skipped` and runs cleanup. Other users are not interrupted. An interrupted write, browser action or tool call is recorded as `uncertain`, so check its effect before repeating it. An interrupted read is recorded as `timed_out`. A tool call stopped by its own `timeoutMs` or by a run cancel after dispatch is recorded as `uncertain` too. These samples count as errors. The run report adds `cancelled` with the number of users cut off, and their iterations are not counted as completed. A failed assertion or cleanup still fails the run.

The worker checks the user’s deadline after each shared snapshot and before sending any new shared operation. Workers and coordinators negotiate individual wait cancellation on the first shared snapshot. After the drain grace a retiring user can cancel its pending `pop`, `await` or `barrier` on that connection. The original request reports the timeout. A completed handoff stays committed. Losing a barrier participant breaks that generation for its peers. A missing cancellation reply closes the connection within ten seconds. Older peers keep the operation’s original timeout. The [two-worker example](coordinate-workers.md#share-a-queue-across-two-local-workers) uses the same coordinator protocol.

A duration deadline does not start the grace. An in-process tool stops only if it honors `ctx.signal`. A native HTTP driver cannot close admission for itself. On drain it keeps running its planned iterations for the drain grace. If it finishes in time the report says `drained`. Past the grace MiniPerf stops the engine gracefully, keeps the requests it measured and fails the run as uncertain, so check the effect of requests in flight. With `drainGraceMs: 0` the engine stops at once and the run reports `drained`. A drain before the program starts sends no traffic.

The `admitted` counter counts iterations that started. Use result files to check completed work. Timed journeys with `initialConcurrency` additionally expose [concurrency](#resize-a-journey-from-the-sdk). Query capabilities before displaying controls for other workloads.

[Journey YAML reference](https://miniperf.io/library/ref-journey.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
