# How a native journey runs

This guide follows the development version of miniperf from a YAML document to a local result. Start with the [library walkthrough](journeys.md) if you want to run the example first. Source links point to the compiler snapshot described here. The packaged JavaScript is under `dist/journey`. When working from an installed package, use the public exports from `@maxoperf/miniperf`.

## When validators load

The CLI, SDK and local MCP server read the same schema catalog. Reading catalog metadata leaves the JSON Schema validators uncompiled. The first validation creates a validator for that schema version. Later checks in the same process reuse it. Each document still gets a fresh validation result. Live control and cohort control also compile their configuration validators on first use.

When changing a schema, run `npm run build` and `npm run check:schemas`. The latter compiles every registered version and checks the historical examples. A successful CLI startup alone cannot detect an invalid schema in a different command.

## Trace one step from YAML to a measurement

```text
CLI or SDK
    │
    ├── plan ─── read YAML → expand flows → summarize scenarios
    │
    ├── compile ── select steps → check dependencies → resolve AI → publish lock
    │
    └── run ─── prepare and check actions → schedule virtual users
                                               │
                              ┌────────────────┼────────────────┐
                              HTTP          browser         user tools
                                               │
                                     runtime decisions
                              └────────────────┼────────────────┘
                                 samples and decision receipts
                                               │
                            local results → optional external report
```

1. [CLI dispatch](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/cli.ts) parses options. [The SDK](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/api.ts) calls the same planner, compiler and execution functions. Use `planJourney` to inspect the requested workload. A plan summary alone cannot establish that selectors will match a page.
2. [Project loading](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/project.ts) selects scenarios and browser matrices. [Flow expansion](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/flows.ts) resolves nested calls, binds parameters and carries directives into AI instructions. Planning and assistant validation resolve each expanded step through the same handler registry as execution. The planner visits transactions, loops and both branch arms but counts only their leaf steps. AI steps can still await compilation. Give repeated flow calls distinct IDs so a developer can address the same expanded leaf after inserting a step.
3. [Dependency discovery](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/dependencies.ts) includes flow pins, datasets, literal uploads and [local tool imports](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/tool-pins.ts). A file containing a tool is executable code. A hash can detect changes but cannot establish whether the author is trustworthy. Review external packages and dynamic dependencies separately.
4. [Compilation](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/compile.ts) keeps explicit actions, reuses matching lock entries and asks the configured AI provider for every other English step. In the example, `Click CSS #reserve` needs the provider once. A runtime instruction stays in the plan until the browser has a live observation.
5. [Execution](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/engine.ts) checks the compiled actions again before scheduling. Each step retains its handler by object identity. Only registered browser actions reach the browser handler. An instruction can produce several actions, each measured at execution. Compare the expanded plan with the lock before interpreting a change in sample counts.

The [local recorder](../site/guides/record-browser.md#start-from-a-browser) captures each frame owner in its parent document before the page handles the event. Same-origin documents send selectors and actions through the top document’s binding, so the final save marker follows them on the same channel. The recorder resets to the main document when leaving a frame and enters nested owners in order. A temporary document identifier keeps edits in different documents separate even when their selectors match. Neither this identifier nor frame URLs become steps. Frame changes count toward the recording limits of 10,000 steps and 8 MiB.

A private child input pins the active top document’s HTTP(S) origin in the scenario’s browser settings. Project readers before 1.18.0 reject the unknown option during browser validation. At replay, a guarded frame fill resolves one element handle and checks the owner chain before sending the value. Opaque frames and mismatched origins fail. A same-origin `srcdoc` or `about:blank` can inherit its parent’s origin. A redirect or navigation cannot move the handle to a new document. The runner sets the checked input or textarea’s value directly and dispatches a bubbling `input` event. Sites that require trusted keyboard events may behave differently. Assertions should verify the resulting application state.

### Locate guidance errors

The project loader and flow resolver check the YAML syntax tree before expanding steps. The same check supplies file coordinates to the CLI and an `invalid_guidance` diagnostic to the SDK and MCP. MCP returns the source kind, one-based position and a fixed correction. It omits paths, file contents and prompt text. A rejected preview produces no write approval.

Only inspect keys owned by the journey grammar. Request bodies and tool arguments can contain similarly named fields. Flow parameters can supply lists of inline rules. After binding parameters, the resolver compares file references with the authored steps so a parameter cannot add a file to `directives`.

## Understand a changed lock

The adjacent lock has one entry per compiled scenario. It records the scenario source digest, dependency hashes and ordered AI entries. Each AI entry includes its identifier, input digest, provider, generated actions and output digest. The input digest incorporates previous actions. Changing a navigation step can invalidate later instructions even when their wording stays the same.

An explicit compile records every selected scenario, including explicit steps with no AI entries. A self-contained project of explicit steps can run frozen without a lock. Once a lock exists, frozen replay checks every selected scenario before sending traffic. If an older lock omits a scenario, or you renamed one, recompile the project and review the updated lock before replay.

A compile stages selected scenarios until inference and dependency checks finish. It checks the current lock again, updates only changed scenarios and validates the full replacement before renaming a temporary file. Untouched scenarios retain their original bytes, including comments and line endings. This protects the previous document if a later scenario fails. Before dispatch, a changed lock file triggers a comparison of the compiler and selected scenario entries. Changes to other entries can merge at publication. Use one writer per project in CI. The local check and rename do not provide a cross-process file lock.

| Symptom | Inspect | Recovery |
| --- | --- | --- |
| Frozen dependency drift | Changed paths in the diagnostic | Restore the reviewed files or compile again and review the diff |
| Stale prerequisite | Earlier actions in the selected scenario | Compile through the affected step with `--until`, then finish the full scenario |
| Superseded compilation | Another writer's lock change | Keep both source revisions, reconcile edits and rerun the preview |
| Inference required offline | Unresolved instruction and inherited directives | Write an explicit action or review the provider before enabling inference |
| Generated actions require review | Actions and provider in the lock | Inspect targets and typed values, then replay with `--frozen` |

A frozen compile prevents new compilation work. Runtime AI, HTTP calls, browser actions and trusted tools can still run. For a provider-free test, check for runtime instructions too. Never rely on a failed compile to undo a tool's external effects.

## Scheduling and state

The engine signals `onExecutionStart` once after the run setup hook and release window checks, before creating scenario workers. The terminal uses this signal to enable controls even if the first request is still in flight. A future release time or ramp can delay traffic.

[The pacer](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/pacing.ts) controls admission per scenario. Two browsers with concurrency three create six virtual users. Each has a separate cookie map, variable scope, optional tool registry and lazily opened browser. Iterations for a user run sequentially. The same browser can retain session state between iterations.

[Variables](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/variables.ts) resolve against the active scope. Use explicit shared operations for coordination within a process. Do not rely on an in-memory queue or barrier to synchronize separate machines. [HTTP execution](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/http.ts) and [browser execution](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/browser.ts) have separate session state. [Cookie transfer](../site/guides/login-session.md#carry-a-login-between-api-and-browser-steps) is opt-in.

After building, run `MINIPERF_TEST_CHROME=/path/to/chrome node --test test/journey-cookie-transfer.test.mjs` to check two users against two loopback origins. Each user creates one order, views it in Chrome and deletes it with a rotated cookie. The browser receipt and API cleanup redirect to the second origin. Expect four logical API samples across the two users. The negative control omits the return transfer and checks that the server refuses deletion.

The fixture keeps its script on the shop origin. Chromium can block a script redirected to another loopback port under local network access rules when Playwright intercepts the page for header overrides. Check the browser console and the destination's request log before diagnosing an assertion timeout. A successful top-level redirect alone does not prove a subresource loaded.

The journey HTTP parser distinguishes the array wildcard `[*]` from a quoted literal `["*"]`. Live compilation and measured requests share one response inspector. It checks a response-wide budget of 4,096 wildcard visits before returning extractions for assignment to the current user. A failed check leaves earlier bindings intact. Generated API plans keep their separate scalar correlation rules.

`SharedOperations` checks the same limits for initial values, counters, queues and waits in both modes. A local run uses the state bound to its variable scopes. A coordinator owns one state for its worker roster and distributes snapshots to the workers.

When a user fails in a run with shared actions, the engine interrupts other sessions and disconnects any coordinator. The worker preserves the original error while interrupted readers record their own failed steps. A session retired during resize stops new iterations and has a [drain grace](#drain-grace) to finish. Independent journeys without shared actions or a coordinator still wait for other users to settle. Inspect results even after a rejection because earlier samples may have been written.

### Follow a browser session control

For local WebDriver sessions, the launcher owns the driver until its status check succeeds. On cancellation or startup failure, the launcher waits for the driver to exit before returning the error. After startup, the session provider handles cleanup. It closes the relays and stops the driver and browser together. A driver that ignores the stop signal gets half a second before MiniPerf forces it to exit.

The manager removes the endpoints from the session record as soon as the lease ends or a caller closes the session. Concurrent close calls share the pending cleanup, including any error. Once cleanup settles, another close returns without calling the provider again.

The [browser session manager](../site/guides/browser-sessions.md#manage-browser-sessions-from-node) keeps a record for each lease. When a provider confirms a pause, takeover or resume, the manager checks that the original record still owns the ID and that its lease is live. This second check matters when a reply arrives before the expiry timer runs or after a provider reuses an ID. Close and expiry discard the endpoints before asking the provider to release the browser. A late reply cannot restore access or trigger a second release.

## Runtime AI and extensions

The [local agent adapter](local-agents.md) passes `-c features.unbounded_connection_retries=false` to `codex exec` for compilation, runtime decisions and assistant requests. The client can otherwise keep reconnecting after its request and stream retry limits have been reached. A refused connection can now reach the adapter as a failed exit. MiniPerf still enforces the call deadline and cancels the process tree when the caller aborts.

[The runtime evaluator](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/runtime.ts) captures evidence with a fresh observation ID. [Provider adapters](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/provider.ts) return structured decisions. The evaluator checks the ID before using the response. Before accepting a pass, failure or action, the evaluator compares the latest observation and browser node identities. It compares resolved link and form destinations inside the page, keeping those URLs out of provider requests. Inspect the live page before retrying an action with side effects. Screenshots may contain private content. Choose an appropriate provider and use synthetic accounts.

[Cursor and agy](../site/guides/compile-review.md#evaluate-a-screenshot-with-cursor-or-agy) use ACP v1 for visual decisions. The answer is limited to 128 KiB. Thoughts and other session updates have a separate 8 MiB limit, 1 MiB per protocol line. The same split applies to the `stream-json` output of agy and Claude Code. Before sending the prompt, MiniPerf checks the agent’s image capability and requires any explicit model ID to appear in the session’s advertised models. It requests an empty MCP server list and rejects native agent tool attempts. A structured request for a MiniPerf tool still goes through the project’s tool grants. Agent configuration, service access and retention remain under the local installation’s control. Text compilation keeps its CLI transport. HTTP streaming options remain unavailable for installed agents.

The provider snapshots the SDK options before validating the endpoint. Reusing the options object for another role cannot send that role’s key to the first endpoint. The original abort signal stays live. On POSIX each installed agent starts a dedicated process group. An exited launcher can leave a worker holding its output pipe open, so cancellation signals the group before awaiting pipe closure. Windows cancellation targets the direct child.

The runtime host resolves required `ai.tools` calls through the step grant before invoking the evaluator. Both live compilation and replay use the same path. The grant caches attempts for the visit. The provider receives untrusted `evidence.lookups` entries with `name` and `result`, and only string grants remain callable. The planner pins method dependencies without executing tools. Results stay out of locks and receipts.

The CLI, SDK and local MCP use one offline catalog. It derives namespace effects and trust requirements from parsed declarations without loading code or resolving bindings. The catalog and frozen review share `resourceDeclaration`. It accepts a pinned tunnel with 1–32 fixed resources and safe method names. The catalog checks each namespace separately. Only the frozen review can check every reference, unused declarations, permissions and the project-wide limit. Worker admission still requires a matching grant.

The offline catalog and the per-step registry derive `aiPhases` from the exact method grant and page injection. The compiler rejects page object consultations before inference or module import. A scheduled call checks the grant at compile time and runs with the user's page at execution. If an HTTP MCP peer assigns a session before initialization fails, cleanup sends one authenticated DELETE with its own five-second deadline. A failed cleanup surfaces separately from the tool's effects.

The registry dispatches a declared `resource` using MCP `resources/read` before the normal tool path. Resource URIs come only from the pinned declaration. Connected inspection matches paged `resources/list` responses locally and returns declared aliases. Discovery never reads the content. The same method permissions, AI data checks, cancellation and server version checks apply to both transports.

[The tool registry](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/tools.ts) supplies named calls to steps, hooks and explicitly authorized AI tools. [External adapters](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/tool-external.ts) cross process or network boundaries. Treat permission to run a local extension as permission to execute its code with your account's access. Start with [a small extension](../site/guides/project-tools.md#extend-the-test).

[Hook dispatch](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/hooks.ts) wraps run, user, iteration, transaction, step, request, tool, decision and browser phases. Project after-hooks run during cleanup. Scenario after-hooks also run on failure. Local step and transaction after-hooks run on success. Use teardown for unconditional cleanup. Keep it idempotent and avoid depending on a live browser after cancellation. A cleanup error can accompany the original failure.

### Engine plugin parts

`src/journey/engine-parts.ts` finds every `{plugin, with}` reference and checks its placement without loading code. `loadParts` imports the named packages and project files after the managed and consent checks, then resolves each reference. A project file and its local imports are part of the project revision.

On the request path the host applies headers and cookies, calls `beforeRequest`, signs, then calls the transport, which is the built-in client unless the scenario names one. The host decodes the response, enforces the size limit, follows redirects and retries, calls `afterResponse`, then runs extraction and checks. Request parts are bounded by the request or step timeout. `create`, output calls and `close` have their own limit. A plugin step runs inside the `Tool` hook phase. Outputs get a copy of every sample through a bounded queue.

### Trace a control visit

Journeys with [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control) validate the expanded tree, including dormant cases, and budget its maximum path before execution. The static source path identifies the condition. A visit ties the run, user, iteration and loop occurrence to its observations. Every attempt gets a new observation ID. The host checks a typed [version 3 decision](api-runtime.md#return-a-typed-decision) before dispatching an authored path. Final completion records the body count and skipped paths separately from the last observation.

[Native control exports](https://miniperf.io/library/ref-cli.html#native-ai-control-exports) carry a source map with the reviewed revision, plugin revision and `aiControlV1` capability. The local host checks the exported files and negotiates the capability before target traffic. Provider credentials stay outside the program. Control messages and inference time stay outside application measurements. A missing terminal cannot stand in for skipped work.

## Trace a native HTTP driver

`nativeProjection` validates the expanded scenario, matches each assertion to its prepared path and passes a literal plan to the native generator. Duplicate instructions retain distinct identities. `nativeDemand` limits the whole run to 30 decisions. A managed worker verifies the assigned engine, uses the supervisor broker and receives only its shard’s decision budget. A local launch requires explicit approval for generated code.

`executeNativeJourney` orders completed samples by request time before sealing second buckets, including on failure. AI verdicts are separate receipts. Local v3 reports label the driver and contain only request metrics. The upload is untrusted visualization data. Managed samples keep the assigned HTTP scenario identity. Neither a prompt nor its evaluation time belongs in a request bucket.

## Results and exchanges

The resolver validates the runtime action after applying mode overrides and flow arguments. This happens while reading the project, before any scenario can ask a compiler for actions. The low-level compiler repeats the check for callers that supply steps directly. Each runtime `type` step needs a string input. Variables can still resolve at execution. The worker checks the same rules when unpacking older archives, before it requests provider work. The original source stays unchanged on failure.

An offline provider may return `{"steps":[{"runtime":"assert"}]}` for a plain `auto` instruction. Lock schema 1.2.0 stores that decision in a single entry. The compiler rejects mixed output, input values, tools, explicit action constraints, saved output and provider-supplied replacement instructions. Frozen replay rebuilds the assertion from the source and effective directives. Runtime permission checks run again after compilation, before opening the browser. Inspection counts the resolved assertion in the managed decision budget. A frozen source copy makes the runtime mode explicit.

During compilation the engine associates each retained runtime step object with its expanded source path. The stable step ID uses the SHA-256 digest of the JSON array `["miniperf-runtime-v1", scenario, path, mode]` prefixed with `mp-`. Here mode is the runtime action such as `read` or `assert`. A prompt edit can retain the same ID. Always bind decisions to the reviewed revision and the individual invocation too. The ID carries no permission to launch or evaluate a step. See [runtime receipts](../site/guides/loop-items.md#match-runtime-decisions-to-yaml).

The HTTP transport owns [read retries](../site/guides/protocols.md#retry-a-busy-http-endpoint). Planning checks expanded steps before dispatch and the transport checks resolved values again. Live compilation and measured replay use the same request function. Each retry discards the interim body before applying cookies or extracting data, prepares fresh tracing headers and keeps redirect restrictions in force. Redirect and retry limits are independent. The timeout signal is shared. The terminal and SDK receive one logical request sample with the final verdict. Count target traffic separately when measuring load.

For built-in HTTP requests MiniPerf times each request with a monotonic clock, ending when the response headers are available. It sums those intervals and rounds once when it selects a terminal response, before reading its body. A manual redirect is terminal. A followed redirect contributes to the sum only when the chain reaches a terminal response. The interval includes client queuing and connection setup. It cannot identify DNS, TLS or body transfer durations individually. The saved reader checks latency units and rollups, accepts older rows without latency and leaves the portable report projection unchanged.

### Cumulative transaction criteria

The project parser validates each `reporting` module before execution. The native runner sends transaction observations to the same cumulative evaluator used by workloads. It does this before any display rollup can double count a sample. For a final `hits != N` comparison, a label with no observations has zero hits. An unavailable rule still fails the journey. The local verdict retains the rule position. A worker reports the process exit code. The frozen plan limits execution to one worker because the evaluator needs the full population. External driver exports and the restricted assistant run profile have separate grammars.

### Journey outcomes

For native TypeScript execution, `journey-outcome` version `1.0.0` records exceptions to ordinary completion. The SDK calls `onJourneyOutcome` once per event. With `run --progress --json`, stderr wraps the event in `journeyOutcome`. Read the same records directly from `journey-outcomes.jsonl` after completion or rejection. The file follows the numeric suffix of its KPI file if the directory already contains a run. External reports exclude this diagnostic stream.

`execution` counts from zero in the selected execution list. User and iteration IDs start at one. `position` uses one-based indexes in the expanded step tree, including branch names. The implicit transaction uses `root`. Loop visits share a position. A skipped branch, an empty loop or the unvisited remainder of a failed list contributes one skip per nested action and tier. A skipped request therefore has both step and request records. MiniPerf never evaluates skipped inputs or guesses how many iterations would have run.

Timed out and uncertain actions still count as failures in each enclosing measured tier. A selector wait can time out before a click. If the driver loses the reply after accepting the click, MiniPerf records uncertainty instead. An AI assertion can also be uncertain when the evidence is inconclusive. Use its runtime receipt to distinguish that case from lost delivery. Inspect the target before replaying a mutation.

Transaction, step and request samples describe overlapping work. Adding the three elapsed times double counts nested actions. The writer finalizes results during cleanup. AI decisions can also produce a separate receipt file. Read [result semantics](results.md) before comparing populations.

[The report reader](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/local-report.ts) reconciles local counts and removes raw messages from the external summary. [Project exchange](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/exchange.ts) handles source bundles separately. [Cloud commands](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/cloud.ts) use explicit previews and reviewed digests. A report upload associates external observations with a revision. It cannot certify which code ran. See [the MaxoPerf walkthrough](../site/guides/exchange.md#exchange-projects-with-maxoperf) for conflict recovery.

## Verify a compiler change

From the repository root with dependencies installed, run the focused contracts. They use local fixtures and controlled provider responses.

```sh
npm run build
node --test test/journey-compile.test.mjs test/journey-progress.test.mjs
node --test --test-name-pattern='publishes no scenario|pending batch' test/journey-cli.test.mjs
```

Check that a provider failure preserves the previous lock, a newer scenario survives an older reply and progress events omit prompts. These checks cover local behavior. A hosted release also needs an independent round trip against its deployed API and a separate managed execution check.

## Bind a journey to a managed run

A supervisor can give each worker a run ID, a runner ID and a path to a version 1 scenario manifest. For a native journey, supply all three environment variables together. The Node SDK takes the same values explicitly in the `assignment` option. Ordinary local runs need none of them.

For a local contract check, save this as `assignment.json` next to a reviewed project whose only execution is `{scenario: shop, executor: http}`. The example IDs are synthetic.

```json
{
  "version": 1,
  "scenarios": [{
    "scenarioId": "scn-0000000001",
    "scenarioRef": "shop",
    "executor": "http",
    "executionIndex": 0,
    "artifactStem": "00-scn-0000000001"
  }]
}
```

<!-- file: shop.yaml -->
```yaml
version: 1
execution: [{executor: http, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: http://127.0.0.1:8787/?item=atlas
```

```sh
MAXOPERF_RUN_ID=run-0000000001 \
MAXOPERF_RUNNER_ID=runner-0000000001 \
MAXOPERF_SCENARIO_MANIFEST=assignment.json \
miniperf run shop.yaml --frozen --json --output ./worker-1
```

```js
import { runJourney } from '@maxoperf/miniperf';

await runJourney('shop.yaml', {
  signal: AbortSignal.timeout(30000),
  directory: './worker-2',
  frozen: true,
  assignment: {
    runId: 'run-0000000001',
    runnerId: 'runner-0000000002',
    manifestPath: 'assignment.json'
  }
});
```

Use a fresh output directory per worker. Assign every execution once, using its zero-based position and the exact scenario name. The default executor is `journey`. Repeated references need distinct IDs. The two-digit filename prefix limits this format to 100 executions. A mismatch or a `--scenario` filter stops execution before compilation. Check the execution order and regenerate the assignment from the reviewed project.

### Follow a public binding into the worker

The project archive lists environment names. Values come from a separate [registration file](../site/guides/bind-project.md#register-public-environment-values). The registration, review, launch confirmation and receipt lookup use the same sorted map. The worker receives one canonical JSON string in `MAXOPERF_PUBLIC_ENV`. MiniPerf removes the variable before reading other bindings, validates the encoding and passes the map into the journey's `env` scope. A key such as `PATH` cannot change the worker's executable search path.

A matching supervisor can supply the public map alongside a [runtime broker grant](#use-the-supervisor-runtime-broker). The worker uses the map to resolve ordinary steps such as `go: "${env.SITE}/cart"` during frozen replay. Local `--env` and provider overrides cannot replace the assignment. Changing the map or the runtime policy invalidates the previous launch confirmation.

If an older archive omitted a bare condition operand such as `env.SITE` or `secret.PIN`, pack the source again. Check the names and approve the new revision. Projects that already listed every binding keep their revision.

After building, run `node --test test/journey-{cloud,frozen-env,public-env}.test.mjs` in Bash. The tests exercise registration and receipt checks, shared flows, tampered manifests and the managed CLI on a loopback server.

### Follow a workspace secret into the worker

A deterministic journey can use [workspace secret references](../site/guides/bind-project.md#register-workspace-secrets) on a matching MaxoPerf release. The archive declares names such as `CATALOG_TOKEN`. Registration maps those names to the IDs of secrets in the destination workspace. The review, launch confirmation and receipt lookup carry the same mapping. Secret values stay out of these records.

1. At worker launch, MaxoPerf checks authorization again. The supervisor uses the worker grant to obtain the current values for the approved IDs. A rotated secret retains its ID. Do not rely on the same credential version across launches.
2. The supervisor sends one compact JSON object through a private pipe or socket on child file descriptor 3. `MAXOPERF_SECRET_FD=3` identifies the descriptor. Secret values stay out of command arguments and environment variables.
3. The worker accepts a map of sorted names to nonempty strings without NUL characters. The encoded object must fit in **65,536 UTF-8 bytes**, including JSON punctuation and escaping. The writer must close its end after the JSON object. A trailing newline, duplicate key or read timeout prevents replay.
4. The frozen journey resolves `${secret.CATALOG_TOKEN}` from the delivered map. Public values such as `${env.SITE}` can arrive separately through `MAXOPERF_PUBLIC_ENV`. A managed secret grant cannot accompany a runtime AI broker grant.

If a worker cannot start, verify the approved IDs, workspace access and worker release. Check the descriptor setup and encoded byte count without logging the grant or payload. Setting `MAXOPERF_SECRET_FD` by hand does not create the private channel. For local replay, use `--secret NAME`.

### Resolve an MCP tunnel locally

The planner walks expanded steps, AI tool grants and hooks with `referencedToolNamespaces`. Each referenced namespace resolves through the project's server registry. The selected aliases join the ordinary tunnel requirements. Offline discovery uses the same server schema and opens no connection.

The compiler can use an existing binding without launching a browser. Live compilation and execution share their operation's tunnel lifetime with tool registries. A per-user client resolves the alias to a validated origin, appends the fixed path and rejects redirects on every HTTP request. The declaration and version pin belong to the project. The actual origin is a launch input. Changing the server can change fresh tool results. A managed tunnel binding alone cannot enable project tools.

For a [credentialed MCP tunnel](../site/guides/project-tools.md#bind-an-mcp-server-through-a-tunnel), the SDK validates the original token with the CLI’s character and length checks before storing it. HTTP and the AI filter must see the same literal value. The registry adds the selected session token to the AI step’s sensitive values. A matching argument stops before dispatch. A matching result stops before delivery to the model. A matching description leaves only the granted method name. These checks cover literal token values. A server must still exclude transformed credentials and other private data.

### Verify a worker resource grant

The development supervisor can exercise a separately reviewed, fixed MCP resource read on one worker. Matching development releases allow [separately approved fixed resource reads](../site/guides/bind-project.md#approve-fixed-mcp-resource-reads) on one deterministic worker. The worker contract is internal. Keep it out of YAML, user CLI arguments, agent prompts and saved project configuration.

1. Inspect the frozen bytes and check `plan.permissions`, `plan.mcpResources` and the selected tunnel destinations. A complete review identifies every method, server version, worker use and required evaluation lookup. Only worker reads are eligible here.
2. The trusted supervisor supplies the reviewed resource digest alongside the project revision, canonical HTTPS origins, run ID, worker ID and expiry. MiniPerf consumes the private envelope once, checks the identity against the assignment and compares the bound origins and source revision before preparation.
3. After resolving the frozen lock, MiniPerf rechecks the revision and reconstructs the resource summary from the exact executable steps. A missing summary, changed digest, runtime evaluator, shared state coordinator, worker partition, secret binding, local override or expired grant stops the run. The grant deadline also bounds work in progress.
4. Only the per-user registry for those verified reads is enabled. Browser paths, scripts, hooks and arbitrary tools receive no extra authority. The server version and returned resource URI must still match. Direct steps and scheduled calls execute in order. A scheduled call retains its argument and method checks.

Run `node --test test/journey-resource-grant.test.mjs` after building the checkout. The HTTPS fixture needs OpenSSL. It verifies both reads, rejects substituted assignments before network access and checks that the result text stays out of console output. A matching digest does not authorize delivery to an AI provider.

### Follow a workspace tunnel into the worker

The frozen inspector lists required tunnel aliases under `plan.executions[].tunnels`. [Managed registration](../site/guides/bind-project.md#register-workspace-tunnels) maps each alias to a tunnel ID and HTTPS origin. The review, launch confirmation and receipt lookup use the same mapping. MaxoPerf verifies that the ID belongs to an active tunnel in the project's workspace and that its origin matches at registration, launch and worker bootstrap.

The supervisor passes the worker `MAXOPERF_TUNNEL_ORIGINS`. For the library example, the value is `{"library":"https://library.example"}`. This compact JSON object contains only aliases and origins, sorted by alias, with an 8,192-byte UTF-8 limit. The worker resolves `${tunnel.library}/choose` to `https://library.example/choose`. The supervisor does not need to pass tunnel credentials or start a tunnel client.

A deterministic worker can receive tunnel origins, public values and workspace secrets together. A worker with an approved runtime AI broker grant can receive tunnel origins and public values. It cannot receive a workspace secret grant. Local `--tunnel` and `--expose` options cannot override the assignment. Managed load plans accept none of these bindings.

In the [runtime library example](../site/guides/approve-runtime.md#review-a-tunnel-and-runtime-ai-together), `MAXOPERF_TUNNEL_ORIGINS` supplies the route and `MAXOPERF_PUBLIC_ENV` supplies the reader label. Neither changes the [runtime broker grant](#use-the-supervisor-runtime-broker). The worker checks the actual browser origin against the grant before sending evidence. A redirect can therefore succeed while the AI assertion fails authorization. Inspect the final destination and the approved policy separately.

The managed worker requires a broker for any runtime AI step in a journey with tunnel bindings. Local tunnel factories, provider overrides and debug callbacks are disabled. After building, run `node --test test/journey-tunnel-origins.test.mjs` to check the CLI and SDK restrictions, including rejection of secrets alongside the broker.

On Linux, install Chrome, OpenSSL and `certutil` (Ubuntu package `libnss3-tools`) to run the browser check. The fixture creates a temporary trust store in its own home directory. A port mismatch must stop evaluation before the browser sends evidence. An exact match permits one evaluation and its completion.

```bash
MINIPERF_TEST_CHROME="$(command -v google-chrome)" node --test test/journey-tunnel-broker.test.mjs
```

At launch, bootstrap, workspace secret retrieval and before dispatching runtime AI decisions, MaxoPerf checks tunnel presence through the same registry used by the console. If a tunnel disconnects, the broker can still record completion for work already dispatched. If bootstrap rejects a reference, compare the active workspace record with the reviewed ID and origin. A successful bootstrap cannot guarantee that the connection stays open or that the application behind the tunnel stays the same. Check the service and its access controls separately.

### Trace managed HTTP and browser requests

An authorized supervisor can supply a trace policy on the assignment. To reproduce it in the SDK, add this property inside the preceding `assignment` object and choose a fresh output directory. Use a test endpoint you control.

```js
trace: {
  v: 1,
  samplePercent: 100,
  baggage: 'maxoperf.run_id=run-0000000001,maxoperf.test_id=tst-0000000001',
  tracestate: 'maxoperf=run-0000000001',
  dynatraceTest: 'SI=MaxoPerf;LTN=Checkout'
}
```

The managed CLI reads the same object as JSON from `MAXOPERF_TRACE_HEADERS`. The run ID must match the assignment. Omit the policy to turn tagging off. Sampling controls the W3C sampled bit. At zero percent, requests still carry correlation fields. Omit `dynatraceTest` unless the target needs `X-Dynatrace-Test`.

A supplied `traceparent` retains ownership of its state. MiniPerf fills missing fields without overwriting existing values. A null HTTP header suppresses its automatic value. Each same-origin HTTP redirect gets a fresh generated context. Crossing origins disables injection for the rest of that redirect chain. Browser tagging is limited to the first origin, including subresources. Review each target URL before including run and test IDs in a request.

Inspect `apm-trace-applied.jsonl` in the worker output. The first row lists transports that attempted tagging. Each subsequent row identifies a transport that received a response after adding at least one header. A row cannot prove that every request was tagged or that an APM backend retained a span. The file contains no header values. This policy covers native journey traffic. Separate load executors need their own instrumentation.

### Divide a fixed load across managed workers

Use one frozen project revision, one manifest and one run ID across the entire group. Give each process a different runner ID and output directory. With three users and two iterations per user, start the first worker with `run shop.yaml --frozen --worker-partition 0/2` and the second with `run shop.yaml --frozen --worker-partition 1/2`. Set the three assignment variables above for each process. In the SDK, add `partition: {index: 0, count: 2}` inside the first assignment and pass `frozen: true` alongside it. Use index 1 on the other worker.

The first worker runs users 1 and 3. The second runs user 2. Expect six completed iterations in total. User numbering continues across browser slots and executions. Dataset rows are divided by the same zero-based remainder. With per-iteration allocation, size each slice for its own busiest worker. Supply each index exactly once. A duplicate index repeats load and missing indices leave gaps. An unpartitioned worker runs the entire project.

Every execution must have at least as many user slots (concurrency times browsers) as workers. Browser overrides, run hooks and tool declarations require a single worker. Shared actions and shared variables require one worker or an explicit coordinator. The [inspected limits](../site/guides/plan-workers.md#check-a-packed-run-before-allocating-workers) distinguish these cases. Partitioned runtime AI requires a managed broker and a shared release timestamp.

### Time a distributed run

For a ramp, arrival rate or duration, supply the **same release timestamp** to every partition. Use Unix milliseconds in `MAXOPERF_RUN_START_RELEASED_AT` or `assignment.releasedAtUnixMs` in the SDK. Keep clocks synchronized. Set the timestamp once in the launcher before starting either process. A time up to 60 seconds ahead gives workers time to load their projects. The engine converts this timestamp to a monotonic clock once. Missing or invalid timestamps and expired duration windows fail before test traffic.

```yaml
execution:
  - scenario: shop
    concurrency: 4
    rampUp: 2s
    arrivalRate: 2
    duration: 10s
```

With two workers and fast requests, the first worker takes slots at 0, 1, 2 seconds and so on. The second takes 0.5, 1.5, 2.5 seconds and so on. The target is 20 iterations total. Ramp positions use the user's index across all browsers in the execution. The rate applies per execution. An idle or late worker skips missed slots. Workers do not borrow unused slots, so a slow request, an uneven split or a late launch can reduce the achieved rate. Time spent launching after release counts against duration. When the window closes, active iterations finish.

To reproduce the scheduling checks run `node --test test/journey-managed.test.mjs test/journey-pacing.test.mjs` after building. If requests start late, compare each worker's clock and launch time to the release timestamp before changing the requested rate.


The run ID supplies `${run.id}`. The writer emits managed v1 KPIs and errors with the assigned scenario identity. The supervisor owns authentication, run and worker attribution on the transport, and delivery. A local manifest grants no cloud permissions. To inspect an assertion failure, keep both LDJSON files even when the CLI exits unsuccessfully.

### Resize a journey from the SDK

The project 1.2.0 schema adds `initialConcurrency` to file version 1. The planner checks that it fits the reserved capacity and that a duration bounds the session. Use a matching CLI and SDK. Older engines reject the new field. See [the executable example](../examples/api/journey/resize.yaml).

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

### Pause, resume and drain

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

#### Drain grace

A user that is stopped, drained or removed by a resize has 30 seconds to finish its iteration. SDK callers can change this with `drainGraceMs`. Past the grace, MiniPerf cancels that user's own HTTP requests, browser and tool calls, records the remaining steps as `skipped` and runs cleanup. Other users are not interrupted. An interrupted write, browser action or tool call is recorded as `uncertain`, so check its effect before repeating it. An interrupted read is recorded as `timed_out`. A tool call stopped by its own `timeoutMs` or by a run cancel after dispatch is recorded as `uncertain` too. These samples count as errors. The run report adds `cancelled` with the number of users cut off, and their iterations are not counted as completed. A failed assertion or cleanup still fails the run.

The worker checks the user’s deadline after each shared snapshot and before sending any new shared operation. Workers and coordinators negotiate individual wait cancellation on the first shared snapshot. After the drain grace a retiring user can cancel its pending `pop`, `await` or `barrier` on that connection. The original request reports the timeout. A completed handoff stays committed. Losing a barrier participant breaks that generation for its peers. A missing cancellation reply closes the connection within ten seconds. Older peers keep the operation’s original timeout. The [two-worker example](../site/guides/coordinate-workers.md#share-a-queue-across-two-local-workers) uses the same coordinator protocol.

A duration deadline does not start the grace. An in-process tool stops only if it honors `ctx.signal`. A native HTTP driver cannot close admission for itself. On drain it keeps running its planned iterations for the drain grace. If it finishes in time the report says `drained`. Past the grace MiniPerf stops the engine gracefully, keeps the requests it measured and fails the run as uncertain, so check the effect of requests in flight. With `drainGraceMs: 0` the engine stops at once and the run reports `drained`. A drain before the program starts sends no traffic.

The `admitted` counter counts iterations that started. Use result files to check completed work. Timed journeys with `initialConcurrency` additionally expose [concurrency](#resize-a-journey-from-the-sdk). Query capabilities before displaying controls for other workloads.

## Trace an approved HTTP assertion through MCP

For [local HTTP assertions](assistants.md#check-a-local-api-response-with-a-model), `journey_http_ai_debug` takes the same workspace path and schema version as `journey_debug`. The server binds the fixture and model to distinct loopback origins at startup. The assistant service reads the file again after approval and checks a digest covering the path, source, dependencies, reviewed GETs, questions, limits and model destination.

The debugger rebuilds a single-user HTTP plan from the approved fields. It disables cookies and redirects and derives assertion IDs from the scenario and step positions. It invokes the shared journey engine without loading or writing a compilation lock. The execution deadline is 60 seconds. Each model call has a 15-second timeout. Request samples count target traffic, while runtime receipts count model decisions and negative assertions. The tool removes its temporary results directory and returns a summary without response bodies.

## Verify a local model with an MCP server

From a built checkout with Chrome installed, replace the endpoint and model alias below. The integration check starts a temporary local site and writes a disposable stdio server. It submits a synthetic instruction and tool data to the loopback model.

```sh
node scripts/ci/tool-journey.mjs http://127.0.0.1:8080/v1 vision
```

Expect one lookup, one compiled click and visits to `/` and `/done`. The script checks the exact fresh selector before launching Chrome. The fixture freezes the reviewed actions, inspects the archive for an empty permission list and deletes the original server script before replay. The freeze pass uses the dependency scanner on all pinned scenarios, branches and hooks to decide whether to omit the registry. It checks the resulting execution again and compares the resolved steps against the original lock. Frozen replay must make no further lookup.

### Inspect the tool dependencies of a frozen copy

The freeze pass leaves a scheduled `Call` as an explicit AI instruction with its exact grant and sets the effective mode to `auto`. The compiler rebuilds the lock offline and checks the resolved actions against the reviewed steps, including the method and arguments. During replay it compares the scheduled action with the lock before running any tool. Compiler-only namespaces are removed after examining all scenarios. A server survives if another retained namespace uses it.

`resourceReview` observes `checkProject` after compilation. The static traversal counts direct and scheduled reads under `worker` and required runtime lookups under `evidence`. A complete review needs only the tools permission, at most 32 distinct read methods, fixed resources with no arguments, a named tunnel and an expected server version. Additional servers, unreferenced methods and model-selected calls prevent a summary. No registry is instantiated.

The SHA-256 digest covers ordered method descriptors, counts, alias, server identity, fixed path, resource URI, AI flag and timeout. It excludes the bound origin and resource contents. Pair it with the archive revision and separately review the actual tunnel destination. CLI and SDK inspection show method names. Local agent confirmations receive only totals and the digest. The review does not change `permissions`, worker limits or managed admission.

When a step grants tools, the host accepts one top-level request or one answer per turn. The local Chat Completions schema lists the approved names and separates requests from steps, browser-pass rounds and runtime decisions. The host checks arguments, duplicates and permissions independently. Tool results stay in the data message. Instructions in those results have no authority.

A generated action sequence narrows the local decoder to the requested length and kinds. MiniPerf checks the order again before accepting the actions. A custom SDK compiler receives a separate copy of the sequence as its optional fourth argument. Mutating it cannot change the project's constraints.

## Qualify a local vision model

From a built checkout, run `node scripts/ci/vision-journey.mjs http://127.0.0.1:8080/v1 vision` against a loopback server with structured multimodal chat completions. Set `MINIPERF_TEST_CHROME` to an executable path or install Chrome. The script starts two concurrent browser contexts for each check. It requires the same element metadata, different screenshot bytes and distinct observation IDs.

The first pair checks a red and a blue background against the same assertion. A false assertion on blue is required. The second pair swaps two buttons with the same accessible name. Each page records the actual clicked index in its title. The model must select the red button on opposite sides in one decision per page. A timeout, stale reference, wrong element or extra observation fails the check. Keep the 20-second runtime deadline when comparing providers.

The reference run used llama.cpp build b13146 with two slots, an 8192-token total context, temperature zero and the vision alias. Both model files came from `ggml-org/Qwen3-VL-2B-Instruct-GGUF` revision `ea6a11058182570be6436b9a2e4ee7f7b49f908d`.

| File | SHA-256 |
| --- | --- |
| `Qwen3-VL-2B-Instruct-Q8_0.gguf` | `b7802e29f71a9e5b5e3f83f613df898a2204342dcea71a231ea501d481813c39` |
| `mmproj-Qwen3-VL-2B-Instruct-Q8_0.gguf` | `69066c8f279ec85ff48ab4059f6ebba0d2932ca57667f2bbdac7d9805bca9e7b` |

### Browser element lifetime

The journey engine resolves selector templates once on entry to each element loop. The browser session owns a map of active element names to Playwright handles and frames. A nested loop saves the previous binding, visits a snapshot of handles, then restores the binding and disposes its handles in a finally block. The ordinary variable scope holds loop counters and explicitly saved results. Handles stay inside the browser session, outside tool arguments, provider payloads and compilation locks. See [the executable example](../examples/api/journey/elements.yaml).

### Keep execution order separate from lock order

The compiler indexes source paths after flow expansion. Each AI path has one preparation job whose actions can execute on multiple visits. The driver uses the same loop implementation as the run engine. It resolves variables for each visit and evaluates only the selected branch. A provider selection is checked against its observed element before the first click.

Lock fingerprints depend on the source prefix. The compiler advances that prefix in file order until it needs an unresolved output digest. It can execute a later branch first and fill the remaining digests when the earlier branch runs. A matching cached prefix is checked before starting live traffic. Once all required entries exist, it assembles the executable steps and checks source and dependency revisions before publication. A failure leaves prior locks intact. External changes already made by the test remain in effect.

### Evaluate a runtime prerequisite during compilation

The live driver checks the evaluator’s declared vision capability and tool trust settings before opening a page. Compilation strips inactive alternatives from the executable step and leaves its runtime mode intact. The browser session, variable scope, request headers and loop bindings span both kinds of steps. A runtime read writes the selected local value to the step's save destination. A runtime type resolves its input locally. After a successful click or type, the session marks the page for settling before the next observation.

The same runtime evaluator checks screenshots, node identity and actionability in both passes. Playwright masks form controls and marked private content during capture. MiniPerf fills those rectangles and one extra CSS pixel on each side with opaque black in the PNG before inference and comparison. This covers the fringe Chrome can paint around a character or control. A change to a visible pixel outside the padded masks still invalidates an action. Inspect the rest of the page before sharing it with a provider. The masks cannot identify every sensitive value on a page. During live compilation it also checks the YAML revision around inference and before a mutation. A changed source produces `RUNTIME_AI_SOURCE_CHANGED`. Each live compile has its own budget. A free session opens on the first runtime visit, admits only runtime instructions and closes on success or error. See the [mixed example](../examples/api/journey/mixed.yaml).

## Check a local run against a reviewed project

With `projectRevision`, [`runJourney`](../site/guides/exchange.md#pin-a-local-run-to-a-project-revision) compares the portable manifest before planning and after preparation. A matching local frozen run creates a fresh results directory and writes `project.revision` before execution. The `externalReport` reader reads the optional pin with the same file identity and change checks as the metrics. CLI and MCP compare it to the selected snapshot before uploading. The server still receives the original external report format. Older results and runs without a pin need manual revision checks. A local file cannot prove execution or protect against deliberate editing.

## Follow a cloud transfer through MCP

The stdio host fixes the origin, account, project, name and token variable at startup. The CLI and agent use the same cloud transport, bundle validation, restoration and report aggregator. The transport rejects redirects. The destination appears in the preview and confirmation. Tool inputs cannot change it.

1. `cloud_preview` loads the selected remote snapshot and resolves local paths through the assistant workspace. It returns counts, revision identifiers, the destination and a report digest when applicable. It keeps one session-local approval record with a random ID, a five-minute deadline and the serialized summary.
2. `cloud_apply` consumes the ID before asking the client for consent. The server compares fresh state to the approved summary both before and after the prompt. Concurrent calls cannot use the same approval. A cancellation during confirmation prevents dispatch.
3. The final comparison and write use the same in-memory bytes. Push passes the reviewed base hash and sequence to the API. Pull reconstructs into a new private directory and checks its revision. Report upload uses the selected revision and a digest over the external aggregate. The client receives the receipt without raw evidence or source.
4. A lost response can leave the outcome unknown. Inspect the destination before retrying. Repeating an unchanged push leaves the head alone. Duplicate report submissions return the existing receipt. A second pull must use a fresh directory.

The [agent walkthrough](../site/guides/launch.md#share-projects-from-an-editor-agent) uses the matching development API. Source is visible to the destination project’s editors. Descriptive metadata such as filenames is visible to the client during approval. Review the project before authorizing transfer.

## Verify a compilation before activation

The activation service reconstructs the reviewed archive and current project in separate private directories. It checks the candidate with frozen compilation, stages the selected scenario records in the local copy, then checks the result against the local dependencies. Both checks run without credentials or inference. Inactive alternatives stay inactive. A partial compilation cannot supply a complete frozen record.

The review digest binds the local project, archive, scenario selection and resulting project. Apply recomputes it, creates the backup exclusively, then checks the workspace again before replacing the adjacent lock by rename. A whole-project rollback restores the original serialized lock when all records match. Selecting a scenario may reformat its own record. The entry YAML and other project files stay in place. Use one writer per project. If the last check fails, the backup may already exist. Inspect it before retrying.

Run the activation and assistant tests with a built checkout. Set `MINIPERF_TEST_CHROME` to a Chrome executable for the live test. It chooses each of two identically labelled buttons, saves the answers and verifies which clicks navigate during frozen playback. The comparison and activation themselves must make zero requests.

```bash
node --test test/journey-activation.test.mjs test/assistant-mcp.test.mjs
node --test --test-name-pattern='activate and roll back' test/journey-live-compile.test.mjs
```

## Follow a browser action through pending requests

The Playwright context emits request, completion and failure events. The observer counts fetch and XHR by frame. It keeps weak references to request and frame objects and reads no request content. After a successful interaction, two empty observations separated by 50 milliseconds end the wait. The observer ignores unrelated frames and requests without an owning frame. Cancellation interrupts the delay. The browser removes the listeners after two five-second caps.

For runtime decisions, the action first checks the destination origin and reports its outcome. Only a successful click or type spends the remaining time on pending requests. The existing DOM check still runs before a visual observation. Measure effects with `MINIPERF_TEST_CHROME=/path/to/chrome node --test test/journey-pending.test.mjs`. Its local checkout has an existing Save button, a delayed fetch, an XHR and a spinner removed by a later timer. The server records any premature click.

For a separate model check, build MiniPerf and start a local structured chat endpoint. Run `MINIPERF_TEST_CHROME=/path/to/chrome node scripts/ci/wait-journey.mjs http://127.0.0.1:8080/v1 MODEL` from the repository root. The script asks the model for an indicator wait and a single click, checks both generated actions before dispatch and replays the frozen lock in Chrome. The only expected paths are `/` and `/ready`. An early click produces `/early`. This check passed with Qwen3-VL-2B-Instruct Q8 at temperature zero. A smaller model can fail the output contract even if the server accepts the schema.

## Test compatibility across installations

From a built Git checkout with npm's cache populated, run `bash scripts/ci/journey-peers.sh > peers.json`. The script needs the Git history containing the previous revision pinned in the script. It builds that revision and installs two independent production CLI and SDK pairs, using npm's cache where it can. CI runs it on every push. The receipt includes package hashes because both development builds can advertise the same package version.

Read each matrix row as one writer and one reader. A reader must validate every shared historical fixture, reject an unsupported archive version and a wrong digest, preserve the unversioned YAML and lock bytes, and replay the restored flow with one loopback GET. An older reader can run that flow even if its schema catalog lacks the editor schema. A newer lock containing a scheduled tool call requires a compatible reader. The script checks that the old reader stops before the tool runs and that the current reader executes it once with explicit trust.

The `ordered` receipt tests the grammar boundary directly. The previous installation compiles a one-action mapping. The current CLI accepts the frozen lock. When the current compiler replaces that mapping with two ordered checks, the older worker must reject the new source before its first request and leave the lock intact. Upgrade all readers before using list syntax in a shared project. Existing projects can keep the original mapping for a single action.

### Use the supervisor runtime broker

This Linux worker integration is for operators testing a pinned MiniPerf release. Use [managed runtime approval](../site/guides/approve-runtime.md#approve-managed-runtime-ai) with the matching MaxoPerf API.

For a synchronized group, each worker has its own supervisor and broker credential. Fleet checks that every grant describes the same approved step catalog. Workers consume a single decision budget in MaxoPerf and use the same release timestamp to schedule load.

Each supervisor launches one frozen worker with its run ID, runner ID and scenario manifest. It supplies a private Unix socket and one handshake secret through `MAXOPERF_RUNTIME_AI_SOCKET` and `MAXOPERF_RUNTIME_AI_HANDSHAKE`. The CLI removes the handshake and socket settings from the process environment before starting a browser. Keep both out of YAML, saved configurations and logs. The signed HTTP credential stays in the supervisor.

1. For each runtime visit MiniPerf opens a connection. It presents the handshake, browser ID and [step ID](../site/guides/loop-items.md#match-runtime-decisions-to-yaml). It checks the returned run, runner, action, operation and exact page origin before sending an observation. A wildcard anywhere in the origin list invalidates a MiniPerf grant. For `type`, the broker node must carry `input: worker`. For `read`, it must carry `variable: worker`. These internal markers keep input resolution and variable assignment in the frozen worker. Other operations accept neither field.
2. The supervisor receives masked screenshots and bounded metadata. It resolves the approved instruction on the server. No local instruction text, typed value or read result travels in the decision request. Review visible page content for sensitive data. This version requires an empty variable reference list and disables tool and provider overrides. A browser observation lists at most 96 elements and 10,240 bytes of element JSON, the MaxoPerf limit. Later elements on a dense page are left out in local and managed runs alike.
3. A wait or scroll requests a new observation with a fresh attempt ID. All decisions share the same invocation ID and a 20-second deadline. A protected action acquires a shared lock on the supervisor fence. The supervisor removes the fence before draining active actions. The worker caps a managed click or fill at two seconds.
4. MiniPerf waits for a completion acknowledgment. If the broker cannot confirm delivery, the run fails with `RUNTIME_AI_RECEIPT_UNCONFIRMED`. Inspect the application and broker records before retrying. An earlier browser action might already have succeeded. A cancel or deadline during a decision closes the connection, so the run reports `RUNTIME_AI_CANCELLED` or `RUNTIME_AI_TIMEOUT` and sends no completion. MaxoPerf answers an uncertain verdict with `RUNTIME_AI_TARGET_UNCERTAIN`. An assertion reports it as `RUNTIME_AI_ASSERTION_UNCERTAIN`, as a local run does.

For the [public cart example](../site/guides/approve-runtime.md#combine-a-public-site-with-an-ai-assertion), the origin check uses the page's actual origin after navigation. The broker grant supplies the allowed origins independently of `SITE`. The worker sends neither the public environment map nor the tunnel map in its decision request. The request identifies the page origin. Values rendered on the page can still appear in the evidence. Keep secrets out of the map and review the destination before allowing evidence sharing.

Run `node --test test/journey-broker.test.mjs` after building on Linux with `/usr/bin/flock`. These checks use a local socket and exercise mismatched grants, response limits, concurrent lock exclusion and an unconfirmed receipt. Set `MINIPERF_TEST_CHROME` to an installed Chrome executable to include the loopback browser check. It tries a public URL with a mismatched origin first, then repeats the assertion with the correct origin. Only the approved origin should produce an evaluation request.

### Native API decisions and request timings

The native host generates each engine script from the reviewed API plan. For each assertion it accepts one observation per virtual user and iteration. The plugin presents a temporary loopback grant and a unique attempt ID. The host checks both before evaluation. Each successful reply must echo the same attempt ID exactly once.

The worker adapter derives the supervisor step ID from the scenario and expanded step position. It takes the origin from the preceding request. Two steps can share identical instructions and still receive separate decisions. The supervisor must acknowledge each receipt before the plugin can receive a verdict. A missing acknowledgment fails the run. The adapter does not authorize runtime steps in portable load archives.

When a supervisor partitions a fixed native API plan, each worker generates its own script after computing its share of the users. The first worker receives users 1 and 3 in a three-user, two-worker run. The second receives user 2. With two assertions and two iterations per user, their exact decision budgets are eight and four. The worker rejects an incorrect budget and waits for the shared release time before starting the engine. A canceled start sends no requests.

Use the [native API guide](../site/guides/native-api.md) for SDK measurement examples. Application samples come from k6 JSON, JMeter XML, Gatling binary results or the Locust request listener. The Locust collector uses 21 bytes per sample and rejects a planned capture larger than 64 MiB before launch. Application timings exclude the model call. Use decision receipts to measure inference separately.

### What the managed inspector sends to the broker

Ordinary frozen inspection exposes step IDs, modes and source paths. An isolated inspector in the managed image also reads the reviewed instructions. It verifies the archive revision, restores the project and checks the compilation lock before deriving both views from the same expanded steps. Each occurrence of a shared flow gets its own step ID.

Managed instructions and directives must be static. Resolve public inputs in ordinary HTTP or browser steps. The private catalog contains the instruction with inherited directives. Keep it out of logs, result artifacts and user-facing inspection receipts. A type step carries the marker `input: worker` and a read step carries `variable: worker`. The worker resolves the actual text and destination from the frozen source. These markers never become form values or variable names in the journey.

Run `node --test test/journey-exchange.test.mjs` after building to check revision binding, repeated flows and separation of the two views. The internal inspector is available to the paired worker image. The registration proof binds the reviewed policy and archive. A changed policy requires a fresh registration.

## How nested flow pins keep their source identity

[The flow resolver](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/flows.ts) uses the same lookup for journey and native API expansion. External pins are exact strings mapped to source bytes and a SHA-256 digest. Inside `scheme://source/path`, a short flow name starts at `flows/` under that source. Relative calls and Markdown paths start in the parent directory. The resolver normalizes dot segments within that source and rejects paths that leave it. Explicit external references can switch sources. Page bindings belong to the host project, so a scenario can update its local page map independently. Only the snapshot hash and content hashes become physical names under `flow-snapshots/`.

## How the compiler reviews reusable targets

[Live page suggestions](../site/guides/page-map.md#find-an-existing-target-before-adding-one) use a separate dependency reader with the same project boundary, digest checks and YAML limits as flow expansion. The reader consults already resolved pins first. In a frozen flow snapshot it skips maps absent from the snapshot. Otherwise it can read additional declared local files. A missing or malformed local file can therefore stop a requested review before the browser starts.

The live driver inspects each eligible AI click before dispatch. It matches page patterns against the current URL and title locally, then emits only the sanitized suggestion and matching names. It compares selector data without executing selectors from the review catalog. For exact and overlapping candidates, the stamp is SHA-256 over JSON-encoded top-level locator entries sorted by key. Ordered fallback arrays retain their order. A label hint carries no stamp.

An agent can compare a reviewed stamp with `planJourney(file, {explain: true})` under `pageUses` after the author accepts the binding. Check the scenario, target and step path as well. A matching stamp only identifies the selector definition. Run the journey again to verify the intended element still responds. The ordinary lock includes only dependencies used by the journey.

When you [bind a compiled AI action](../site/guides/page-map.md#bind-an-ai-action-to-a-page-map), flow expansion resolves the named element before validating the alternative. The resolver records the same path and stamp used for an ordinary browser step. It checks the locator independently so a page file cannot supply an expected value, input or hook. The action validator then checks the operation against the declared AI intent. Runtime mode retains the source and dependency checks and strips the inactive action before evaluation. The [repair example](../examples/api/journey/repair.mjs) changes only the compiled Buy selector while keeping the neighboring Cancel step and the AI resolution intact.

### Ordered compiled actions

The project 1.1.0 schema accepts a list in `ai.compiled`. The YAML file still uses `version: 1`. A single mapping stays readable under 1.0.0. The compiler validates all children before the browser starts. For an active pin, `compiledTwin` derives the operation from each validated child. It checks any explicit intent without rewriting the source. A named read passes the parent's save destination to its child. The MCP fixture debugger applies its own narrower action allowlist to each expanded child. In runtime mode, journey schema 1.10.0 defaults a missing action to `assert`. The resolver checks inactive pins against that action. It rejects a conflicting click or type before contacting a provider. The normalized assertion uses the same runtime node ID, broker mode and receipt as an explicit assertion. The source digest includes child order, inputs, expectations and locator priority. Changing any of them invalidates frozen replay.

A sequence becomes a transaction with one measured step per action. Local hooks surround the group once. Child IDs use the parent ID and a local name or ordinal. Live compilation dispatches the same children in order through the parent browser session. A named page binding records the source path, including the zero-based list index. Runtime selection strips the entire alternative. A failed runtime evaluation never dispatches a compiled fallback.

Provider-generated clicks, input and text checks can carry ordered `locators`. These locks use the 1.1.0 schema with file version 1. The schema catalog retains 1.0.0 for older readers. Compile and replay with matching builds. The compiler checks variable references inside every locator, including lower-priority alternatives, and checks the action type again on cached replay. An assertion instruction accepts only generated `assertText` entries. A provider can return several checks in one response. Their samples use the same parent and numbered child labels as authored sequences.


### The browser pass

A browser pass compiles a line against the page itself. `--live` forces it for every selected scenario, one after another with its own browser. Without `--live`, it needs `--allow-generated` (or a yes on a terminal), no `--no-share-page`, no tunnel bindings and a line that still needs the page. `api.ts` first runs the compiler with `precheck` on every scenario. That pass only validates the reusable prefix, asks no provider and drives no browser. It returns the lines that remain open. A scenario with open lines gets a driver. If the driver reports `LiveUnsupported` (hooks, browser scripts, file actions or frame switches), the scenario compiles offline with a warning, unless `--live` forced it, which fails instead.

Each driver may visit only origins its scenario names in a `go` step, instruction or directive. The host enforces this and validates every action. The provider only proposes.

A built-in provider gets a view of the page, then asks for a DOM part or a screenshot, returns actions, asks a question or says why it cannot (`page-look.ts`, the loop in `compile.ts`). A plugin or SDK compiler gets the page fields `url`, `targets`, `forms`, `headings` and `done` in rounds. Both stop after 10 rounds or 40 actions. The user side is in [how AI reads your page and acts](../site/guides/compilation.md#how-ai-reads-your-page-and-acts).

### Verify selector and provider behavior

Reviewed `press` and `wait` actions accept ordered locator lists starting with journey schema 1.14.0. Page resolution binds the referenced selectors before validating active and inactive alternatives. Page data supplies selectors only. The step owns the key, condition and duration. A press dispatches once to the first attached match. A visible wait searches for any visible match, and a negative presence wait requires every alternative to be absent. Provider responses and generated locks retain their existing key press and wait shapes. Exercise both live compilation and frozen replay with `test/journey-twins.test.mjs` and `MINIPERF_TEST_CHROME`.

Reads use the first attached alternative. Assertions keep that choice even if a different element would satisfy the expectation. For clicks the driver checks visibility, enabled state, stability and pointer access before dispatch. It uses a hover trial for hit testing because a timed-out click trial can deliver a real event. A slow hover probe alone does not justify choosing the next locator. The driver checks for an obstruction or disappearance before skipping the target. Once the driver sends a click, a failed acknowledgement ends the step. Retrying on a second target could submit an order twice.

From a built checkout, run the same regression cases against installed Chrome and Playwright Firefox.

```sh
MINIPERF_WAIT_BROWSER=chrome node --test test/journey-locator-fallback.test.mjs
MINIPERF_WAIT_BROWSER=firefox node --test test/journey-locator-fallback.test.mjs
node --test test/journey-streaming.test.mjs test/journey-shared-state.test.mjs
```

With `stream: true`, the HTTP adapter assembles one UTF-8 response from server-sent events under the original deadline. The assembled answer is limited to 128 KiB and the event traffic around it to 8 MiB. Only a single choice ending in `stop` followed by `[DONE]` can produce a decision. A partial response that looks like a tool request has no effect. Structured responses still go through schema validation. The adapter sends one request per turn and never silently switches to buffered inference.

## YAML key compatibility

`src/journey/yaml-keys.ts` resolves keys by their position in the native grammar.
The parser reads source locations from the original document. Execution timing
uses `src/journey/timing-keys.ts`. Shared flow and page bytes stay intact for
hashing. Source edits address the literal key. Project schema 1.3.0 adds both
spellings to the editor while keeping earlier validators available. The YAML
file still declares `version: 1`. Rebuild a lock when changing the source.

For a new key add a pair of fixtures with equivalent plans, a duplicate spelling
failure and a literal payload containing both names. Check the CLI and local MCP
from the same workspace. Use an alias-aware runner and inspector together
before uploading a project that uses the new spellings.
