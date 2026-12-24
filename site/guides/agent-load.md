# Run load tests from your agent
<!-- navigation {"group":"agents"} -->

Plan, start, resize and compare a load test through the local MCP server. Every start needs a reviewed plan and a limit that you set. [Connect a workspace](mcp.md#connect-a-workspace) first.

## Run a small load test

With the original `--allow-local-run` configuration, install k6 and save this separate file as `load.yaml` in the workspace using your editor. The `project_create` tool accepts native journeys only. Keep the fixture running.

```yaml
# A small load test lets the agent preview the traffic budget before execution.
execution:
  - executor: k6
    scenario: smoke
    concurrency: 1
    iterations: 6
    cohortControl: {maxVus: 2}
scenarios:
  smoke:
    requests:
      - http://127.0.0.1:8080/user.json
```

Call `run_review` with `{"schemaVersion":"1.0.0","path":"load.yaml"}`. Inspect the URL, request count, and worker ceiling. The review sends no traffic. Within five minutes, call `run_start` with the same schema version, `reviewId`, and the `planDigest` from `plan.planDigest`. Approve the form. Poll `run_status` with the schema version, returned `runId`, and same digest. Keep the stdio session open until the process exits.

The same tools run a reviewed API, browser or mixed journey without k6. Give `run_review` a scenario of GET `request`, `go`, `click`, `storeText` and `assertText` steps with one execution that sets `concurrency`, `initialConcurrency`, `duration` (at most 30s) and `arrivalRate`. Browser journeys allow two users, API journeys eight, and both stay within 100 requests. Pages run with scripts disabled and load only the reviewed `go` URLs.

If k6 is outside the trusted search path, set `MINIPERF_K6_PATH` to its absolute executable path in the server environment. When finished, restore the read-only configuration, disconnect, and stop the fixture with Ctrl+C.

## Estimate native API decisions before exporting

Save the [API guide](native-api.md) example as `api.yaml` in the workspace. In a read-only session ask your agent to compare the four export targets. Here is the first tool call.

```json
{"name":"journey_compile","arguments":{"path":"api.yaml","executor":"k6"}}
```

Repeat with `jmeter`, `locust` and `gatling`. Each should report two users, three iterations, six requests and up to six decisions. File names vary by engine. The tool returns counts and names without exposing instructions, URLs or generated source. It writes no files and starts no engines. Omit `scenario` and `frozen` for this operation. Review the project before using the export command in the guide.

To reproduce the call without an agent, save these three JSON messages as separate lines in `rpc.jsonl` beside `api.yaml`. The first two messages open the session. The last requests a k6 export estimate. Run the command from that directory with `jq` installed.

```json
{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26","capabilities":{},"clientInfo":{"name":"bookshop","version":"1.0.0"}}}
{"jsonrpc":"2.0","method":"notifications/initialized"}
{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"journey_compile","arguments":{"path":"api.yaml","executor":"k6"}}}
```

```sh
miniperf mcp --workspace . < rpc.jsonl | jq -r '.result.content[]?.text' | jq .
```

## Check a regional load before launch

Start the local MCP server with cloud reads enabled for the intended account, project and saved name. Ask your agent to call `cloud_review` with the test ID returned by registration.

```json
{"schemaVersion":"1.3.0","testId":"tst-0123456789"}
```

Compare `placement.regions` with your approved list in order. Each weight applies to a whole region. With one worker in each of two regions, weights of 1 and 2 split six users into two and four. Reversing the rows also changes which workers consume the first CSV records. Older review versions reject a regional test to prevent accidental omission of the second region.

This tool only reads the summary. Use `miniperf cloud review` for the private launch file. Keep that file out of chat and confirm the exact load and destination before launch.

## Review a frozen load without starting it

Use `project_inspect` on a [packed load project](plan-workers.md#preview-weighted-worker-groups) in the MCP workspace. For example, to check how 11 virtual users split across two groups, send this tool call.

```json
{
  "name": "project_inspect",
  "arguments": {
    "path": "bundle.json",
    "workerGroups": [{"count": 2, "weight": 2}, {"count": 1, "weight": 1}]
  }
}
```

For a single execution, expect `workers[].users` of 4, 3 and 4. Both first workers belong to group 0. For a flat comparison, replace `workerGroups` with `"workers": 3`. That yields 4, 4 and 3. Omit both fields for a summary. Supply `revision` with the reviewed SHA-256 to reject a different bundle.

The tool reads JMeter, Locust, Gatling and k6 load bundles. It returns counts, schedules and the revision. Execution order matches YAML order. Scenario names, file contents and bindings stay private. The tool does not launch workers or reserve cloud capacity.

## Operate a local load fixture

On Linux or macOS, add `"--allow-local-run", "http://127.0.0.1:8080"` to the stdio server arguments to enable the [`--allow-local-run` tools](../../agent-skill/references/tools.md). Supply the port of a fixture you own. Install k6 locally and set the server’s `MINIPERF_K6_PATH` to its absolute executable path if it is outside the trusted search path. Existing read-only clients can continue using their current configuration.

```yaml
execution:
  - executor: k6
    scenario: smoke
    concurrency: 1
    iterations: 6
    cohort-control: {max-vus: 2}
scenarios:
  smoke:
    requests:
      - http://127.0.0.1:8080/work
```

All five tools take `schemaVersion: "1.0.0"`. Their input and output contracts are available through MCP tool discovery and the schema catalog. [Schema catalog](../../docs/schemas.md)

| Tool | Inputs after the version | Result |
| --- | --- | --- |
| `run_review` | Workspace-relative YAML path | Target URLs, plan digest, limits and a five-minute review ID. Review generates zero traffic. |
| `run_start` | Review ID and plan digest | After a form approval, the server rechecks the project and starts the CLI. Keep the returned run ID. Repeating the same successful start during the session returns the same run while its receipt is retained. |
| `run_status` | Run ID and plan digest | Poll for process state and the native actor’s registration ID, revision, target, assigned, busy, completed, failed and draining counts. The actor is null during startup and after exit. |
| `run_control` | Run ID, plan digest, actor ID, registration ID, expected revision and new worker target | The approver sees the plan, target URLs, limits and exact worker change. The tool returns the scheduler receipt. Poll status for the measured effect. |
| `run_cancel` | Same actor and revision binding as control | After approval, the scheduler stops admitting new work and drains in-flight requests. Poll for the final process exit. |

### API, browser and mixed journeys

`run_review` also accepts a journey with one scenario of `request` (GET), `go`, `click`, `storeText` and `assertText` steps, under the same step policy as `journey_debug_start`. It needs one execution with `concurrency`, `initialConcurrency`, `duration` and `arrivalRate`:

```yaml
scenarios:
  checkout:
    steps:
      - request: {url: "http://127.0.0.1:8080/api", status: 200}
      - go: http://127.0.0.1:8080/app
      - assertText: {css: h1, expected: ready}
execution:
  - {scenario: checkout, concurrency: 2, initialConcurrency: 1, duration: 8s, arrivalRate: 2}
```

The ceiling is eight virtual users without `go` steps and two with them, 30 seconds of admission, 100 requests in total (arrivals times request attempts and navigations per iteration) and 60 seconds of wall time. Each approval form lists the steps and the admission schedule. Model steps, variables, includes and plugins are refused. The journey runs inside the MCP server process. Its Chrome pages run with scripts disabled and can load only the reviewed `go` URLs, in order; every other request is aborted, so pages load without stylesheets, images or scripts. `run_status`, `run_control` and `run_cancel` work as above.

`project_validate`, `project_preview` and `project_apply` check the general journey format, which allows more than this profile. A file they accept can still be refused by `run_review`. Call `run_review` after an edit to find out. It sends no traffic.

The k6 profile runs one generated finite cohort at a time. It accepts literal GETs to paths at the configured origin, with a plan maximum of eight workers, 100 requests in total and 60 seconds of wall time. It permits up to sixteen concurrency change submissions per run. A subsequent increase waits until workers from any previous decrease have drained. A stop remains available after the change budget is exhausted. Query strings, executable scripts, includes, services, custom environment, plugins and redirects are outside this launch profile.

The stdio session owns the child and its private control socket. Closing the connection stops the child and removes its temporary state. A newly connected client may review the workspace again. A new review and approval are required to start a new run. Prior session IDs, review tokens and control revisions cannot be reused after reconnect.

Installed inference providers can serve explicitly approved authoring and diagnosis requests. [SDK contract and CLI selection](../../docs/inference-providers.md)
