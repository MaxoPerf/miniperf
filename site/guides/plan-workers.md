# Preview the worker split
<!-- navigation {"group":"load"} -->

Review the project files, compare worker counts and check the frozen plan before allocating capacity.

## Package JMeter requests and k6 together

The [mixed example](../../examples/performance/mixed-load/load.yaml) runs one user per scenario for two iterations each. JMeter reads the request list. k6 runs [purchase.js](../../examples/performance/mixed-load/purchase.js) with the target from its execution row. Both point to the local library fixture.

```yaml
execution:
  - scenario: catalog
    concurrency: 1
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 1
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
```

Preview the files and revision without starting a load test.

The file [`load.yaml`](../../examples/performance/mixed-load/load.yaml):

<!-- file: examples/performance/mixed-load/load.yaml -->
```yaml
# Package a request list beside an authored k6 script
# The catalog scenario sends a Browse request using JMeter. The purchase scenario
# uses k6 to run purchase.js with TARGET set to the same loopback server. Each
# scenario has one user and two iterations.
execution:
  - scenario: catalog
    concurrency: 1
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 1
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
```

```bash
miniperf project pack examples/performance/mixed-load/load.yaml --json
```

You should see only `load.yaml` and `purchase.js`. Packing reads the script without running it. Changing either file changes the revision. Keep each script beside the YAML. Review the script and [declare any CSV files](pack-requests.md#package-csv-inputs-for-k6-and-jmeter) before sharing. Only `TARGET` and `TEST_*` string values are supported in the k6 environment. Keep secrets out of both files.

To check the worker count and the users per scenario locally, replace `REVISION` with the preview hash and use a new output file.

```bash
miniperf project pack examples/performance/mixed-load/load.yaml --revision REVISION --output load.json
miniperf project inspect load.json --revision REVISION --frozen --json
```

The version 2 plan should show two users and one worker. Each execution has two iterations. The inspector reads the saved project without launching either executor. From Node.js, use the same check in your editor or review script.

```js
import { inspectFrozenJourneyBundle } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('load.json', process.env.REVISION);
console.table(plan.executions.map(({ name, executor, users, iterations }) =>
  ({ name, executor, users, iterations })));
```

For a managed run, replace both loopback URLs with a target you control that the worker can reach. Preview the new revision. Follow [project exchange](exchange.md#exchange-projects-with-maxoperf) using `examples/performance/mixed-load/load.yaml` and a fresh name such as `mixed`. At [registration](launch.md#register-and-launch-a-managed-revision), use `--workers 1` and omit synchronized start and runtime AI options. This development path requires a worker certified for both load executors. The preview should show two users. Check the revision and destination before authorizing traffic.

### Preview a distributed load before launch

The [two-worker example](../../examples/performance/mixed-load/group.yaml) assigns three users to JMeter and two to k6. Each scenario requests two iterations. From the repository root, preview the revision and substitute its hash for `REVISION`.

The file [`group.yaml`](../../examples/performance/mixed-load/group.yaml):

<!-- file: examples/performance/mixed-load/group.yaml -->
```yaml
# Split a mixed workload across two workers
# The catalog request uses three JMeter users. The purchase script uses two k6
# users. Both executions specify two iterations. The script reads TARGET from its
# environment.
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 2
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```bash
miniperf project pack examples/performance/mixed-load/group.yaml --json
miniperf project pack examples/performance/mixed-load/group.yaml --revision REVISION --output group.json
miniperf project inspect group.json --revision REVISION --frozen --workers 2 --json
```

Look at `workers` in the output. Every worker needs at least one user per scenario. The smaller scenario has two users, so a request for three workers fails before launch.

| Worker index | JMeter users | JMeter iterations in total | k6 users | k6 iterations in total |
| --- | ---: | ---: | ---: | ---: |
| 0 | 2 | 4 | 1 | 2 |
| 1 | 1 | 2 | 1 | 2 |

The worker with the lower index receives the extra JMeter user. JMeter runs two loops on each thread. k6 shares each worker's iteration budget across its local users. This example makes one HTTP request per iteration. A script that calls several endpoints can send more requests. Native thread and virtual user numbers are local to each process.

For an agent or Node.js integration, read the approved file and check the same split programmatically.

```js
import { inspectFrozenJourneyBundle, previewLoadWorkers } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('group.json', process.env.REVISION);
const workers = previewLoadWorkers(plan, 2);
console.table(workers.map(({ index, users }) => ({ index, users })));
```

To run in a development MaxoPerf installation with distributed load support, replace both loopback targets, review the new revision and [upload the project](exchange.md#exchange-projects-with-maxoperf). Use `--workers 2` at registration. The CLI requests a synchronized start. A certified distributed worker image is required. Review the five users and the traffic budget before confirming. The worker applies the YAML schedule to k6. Keep the schedule in YAML and omit competing schedule options from the script. This path does not support runtime AI or live pause.

### Preview weighted worker groups

To compare two ways to divide the same load, copy [k6.yaml](../../examples/engines/load-lab/k6.yaml) to `examples/engines/load-lab/weighted.yaml`. Set `concurrency: 11` and `iterations: 3`. Keep the script and CSV beside the YAML. Run the first command and replace `REVISION` with the resulting hash.

Your `weighted.yaml` looks like this:

<!-- file: weighted.yaml -->
```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml  # MiniPerf passes the load settings to the script.
    concurrency: 11 # Total readers across all workers.
    iterations: 3   # Budget 33 lookups across the three workers.
    files: [items.csv]  # Include the CSV when packaging this script.
scenarios:
  books:
    script: k6.js     # The script reads items.csv beside it.
```

```sh
miniperf project pack examples/engines/load-lab/weighted.yaml --json
miniperf project pack examples/engines/load-lab/weighted.yaml --revision REVISION --output weighted.json
miniperf project inspect weighted.json --revision REVISION --frozen --workers 3 --json
miniperf project inspect weighted.json --revision REVISION --frozen --worker-groups '[{"count":2,"weight":2},{"count":1,"weight":1}]' --json
```

If you already have the [registration file](launch.md#register-load-across-aws-regions), use the same file for this comparison. MiniPerf validates the rows locally, uses their order, counts and weights, and omits the region names from the worker summary. The bundle stays unchanged.

```sh
miniperf project inspect weighted.json --revision REVISION --frozen --regions @regions.json --json
```

The flat preview assigns `[4, 4, 3]` users. With weights of 2 and 1 the groups receive seven and four users. The first group divides seven users across two workers. The second keeps four on one worker. That gives `[4, 3, 4]` users and `[12, 9, 12]` iterations. A group's `count` changes how many workers share its allocation. Its `weight` applies once to the whole group.

Use the same groups with the SDK. Set the `REVISION` environment variable to the reviewed hash first.

```js
import { inspectFrozenJourneyBundle, previewLoadWorkers } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('weighted.json', process.env.REVISION);
const groups = [{ count: 2, weight: 2 }, { count: 1, weight: 1 }];
const workers = previewLoadWorkers(plan, groups);
console.table(workers.map(({ index, groupIndex, users, executions }) => ({
  index, groupIndex, users, iterations: executions[0].totalIterations
})));
```

Both previews run offline. They leave the package unchanged. For a managed load, [register the ordered AWS regions](launch.md#register-load-across-aws-regions) explicitly. Review that placement separately before approving a run.

## Check a packed run before allocating workers

For a journey, compile the project first, then pack it with its lock. For a load plan, pack the YAML directly. Inspect exactly the bundle you intend to run. The optional revision argument protects against inspecting a different valid bundle.

```sh
miniperf project inspect library.json --frozen --revision REVISION --json
```

The check restores the archive into a private temporary directory and runs the same frozen compiler and structural checks as replay. It removes the temporary checkout on exit. A changed flow with an old lock fails even when the archive digest is valid. Recompile from reviewed source and pack again.

Check `plan.coordination` before choosing a worker count. A frozen archive with `"coordination": "shared-v1"` needs one copy of the shared state for the whole run. Use one worker unless the frozen plan and your managed release both support a coordinated group. A single worker can still run many users. The [handoff example](../../examples/api/journey/shared-workers.yaml) runs two users on one worker. A worker limit of one by itself can also mean the scenario has only one user.

Before packing, run `miniperf plan examples/api/journey/shared-workers.yaml --json` or call `project_validate` in the local MCP. Check each scenario for `coordination`. The indicator covers declared shared variables and shared actions, including actions inside branches and loops. It never includes queue names or shared values. A request body containing a key named `push` remains ordinary request data.

Read `plan.executions` in order. A concurrency of three on two browsers contributes six users. `plan.users` totals the matrix across executions. `plan.maxWorkers` limits partitioning. Capacity still needs separate approval. Projects with hooks or project tools need a single worker. The [local](coordinate-workers.md#share-a-queue-across-two-local-workers) and [cross-host](coordinate-workers.md#share-state-across-hosts-with-mutual-tls) SDK supervisors can coordinate a shared project independently of MaxoPerf. Inspect the browser flag even when an execution is labeled HTTP. A cookie transfer can require a browser.

For shared state, `maxWorkers` stays at one for independent execution. A second field, `coordinatedMaxWorkers`, gives the ceiling with a coordinator. For example, the handoff project reports the following limits.

```json
{ "coordination": "shared-v1", "maxWorkers": 1, "coordinatedMaxWorkers": 2 }
```

The ceiling is the smallest user count across all executions, capped at 10,000. MiniPerf omits the second field when fewer than two users can participate in each execution, or when runtime AI, project hooks, tools or MCP servers prevent this kind of placement. If the field is missing, use `maxWorkers`. These limits come from inspection. Leave them out of your YAML.

MaxoPerf also checks the synchronized start, installed coordinator and certified runner release. An uncertified deployment still requires one worker. If a group request fails, inspect the release and placement before changing the requested count.

```js
import {inspectFrozenJourneyBundle} from '@maxoperf/miniperf';

const {plan, bindings} = await inspectFrozenJourneyBundle('library.json', reviewedRevision);
for (const execution of plan.executions) {
  console.log(execution.name, execution.users, execution.browsers, execution.tunnels);
}
console.log(plan.decisionBudget, plan.permissions, bindings);
```

Agents can use the result to explain runtime decision estimates and request missing bindings. An unknown estimate stays unknown. No tools, browsers, network requests or inference providers run during inspection. Names and file paths may be private. Do not treat the report as permission to execute a project or as proof of provider access, browser availability or final cost.

## Divide a fixed load across managed workers

Use one frozen project revision, one manifest and one run ID across the entire group. Give each process a different runner ID and output directory. With three users and two iterations per user, start the first worker with `run shop.yaml --frozen --worker-partition 0/2` and the second with `run shop.yaml --frozen --worker-partition 1/2`. Set the three [assignment variables](coordinate-workers.md#share-a-queue-across-two-local-workers) `MAXOPERF_RUN_ID`, `MAXOPERF_RUNNER_ID` and `MAXOPERF_SCENARIO_MANIFEST` for each process. In the SDK, add `partition: {index: 0, count: 2}` inside the first assignment and pass `frozen: true` alongside it. Use index 1 on the other worker.

The first worker runs users 1 and 3. The second runs user 2. Expect six completed iterations in total. User numbering continues across browser slots and executions. Dataset rows are divided by the same zero-based remainder. With per-iteration allocation, size each slice for its own busiest worker. Supply each index exactly once. A duplicate index repeats load and missing indices leave gaps. An unpartitioned worker runs the entire project.

Every execution must have at least as many user slots (concurrency times browsers) as workers. Browser overrides, run hooks and tool declarations require a single worker. Shared actions and shared variables require one worker or an explicit coordinator. The [inspected limits](#check-a-packed-run-before-allocating-workers) distinguish these cases. Partitioned runtime AI requires a managed broker and a shared release timestamp.

[Workload YAML reference](https://miniperf.io/library/ref-workload.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
