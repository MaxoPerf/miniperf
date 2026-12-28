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

## Scheduling and state

The engine signals `onExecutionStart` once after the run setup hook and release window checks, before creating scenario workers. The terminal uses this signal to enable controls even if the first request is still in flight. A future release time or ramp can delay traffic.

[The pacer](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/pacing.ts) controls admission per scenario. Two browsers with concurrency three create six virtual users. Each has a separate cookie map, variable scope, optional tool registry and lazily opened browser. Iterations for a user run sequentially. The same browser can retain session state between iterations.

[Variables](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/variables.ts) resolve against the active scope. Use explicit shared operations for coordination within a process. Do not rely on an in-memory queue or barrier to synchronize separate machines. [HTTP execution](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/http.ts) and [browser execution](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/browser.ts) have separate session state. [Cookie transfer](../site/guides/login-session.md#carry-a-login-between-api-and-browser-steps) is opt-in.

After building, run `MINIPERF_TEST_CHROME=/path/to/chrome node --test test/journey-cookie-transfer.test.mjs` to check two users against two loopback origins. Each user creates one order, views it in Chrome and deletes it with a rotated cookie. The browser receipt and API cleanup redirect to the second origin. Expect four logical API samples across the two users. The negative control omits the return transfer and checks that the server refuses deletion.

The fixture keeps its script on the shop origin. Chromium can block a script redirected to another loopback port under local network access rules when Playwright intercepts the page for header overrides. Check the browser console and the destination's request log before diagnosing an assertion timeout. A successful top-level redirect alone does not prove a subresource loaded.

The journey HTTP parser distinguishes the array wildcard `[*]` from a quoted literal `["*"]`. Live compilation and measured requests share one response inspector. It checks a response-wide budget of 4,096 wildcard visits before returning extractions for assignment to the current user. A failed check leaves earlier bindings intact. Generated API plans keep their separate scalar correlation rules.

`SharedOperations` checks the same limits for initial values, counters, queues and waits in both modes. A local run uses the state bound to its variable scopes. A coordinator owns one state for its worker roster and distributes snapshots to the workers.

When a user fails in a run with shared actions, the engine interrupts other sessions and disconnects any coordinator. The worker preserves the original error while interrupted readers record their own failed steps. A session retired during resize stops new iterations and has a [drain grace](../site/guides/pace-users.md#drain-grace) to finish. Independent journeys without shared actions or a coordinator still wait for other users to settle. Inspect results even after a rejection because earlier samples may have been written.

## Runtime AI and extensions

The [local agent adapter](../site/guides/local-agents.md) passes `-c features.unbounded_connection_retries=false` to `codex exec` for compilation, runtime decisions and assistant requests. The client can otherwise keep reconnecting after its request and stream retry limits have been reached. A refused connection can now reach the adapter as a failed exit. MiniPerf still enforces the call deadline and cancels the process tree when the caller aborts.

[The runtime evaluator](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/runtime.ts) captures evidence with a fresh observation ID. [Provider adapters](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/provider.ts) return structured decisions. The evaluator checks the ID before using the response. Before accepting a pass, failure or action, the evaluator compares the latest observation and browser node identities. It compares resolved link and form destinations inside the page, keeping those URLs out of provider requests. Inspect the live page before retrying an action with side effects. Screenshots may contain private content. Choose an appropriate provider and use synthetic accounts.

[Cursor and agy](../site/guides/local-agents.md#evaluate-a-screenshot-with-cursor-or-agy) use ACP v1 for visual decisions. The answer is limited to 128 KiB. Thoughts and other session updates have a separate 8 MiB limit, 1 MiB per protocol line. The same split applies to the `stream-json` output of agy and Claude Code. Before sending the prompt, MiniPerf checks the agent’s image capability and requires any explicit model ID to appear in the session’s advertised models. It requests an empty MCP server list and rejects native agent tool attempts. A structured request for a MiniPerf tool still goes through the project’s tool grants. Agent configuration, service access and retention remain under the local installation’s control. Text compilation keeps its CLI transport. HTTP streaming options remain unavailable for installed agents.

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

A live compile (the default for a question without a rule in the lock when the visit is consented to by a yes on a terminal or by `--allow-generated`, or `--live`; page sharing on) records a tape of the visit: one entry for each step that ran, in order, for HTTP, WebSocket, gRPC, plugin and browser steps, with the page before and after a browser step. The question that follows is compiled with the tape in `PredicateRequest.evidence`, with the entry that the question is about marked, and with the steps after it as written. The tape holds no timings, dates, cookies or credentials, shows request bodies by their keys only, and has fixed byte limits (`evidenceLimits` in `src/journey/question-evidence.ts`): the marked entry is kept whole up to its own limit and the farthest entries are cut first. A fixed rule is kept only if it gives the model's own answer on the marked entry. In the final choice, a reply that is not a rule (a look, a runtime answer or an invalid reply) keeps the first rule and the compile emits a warning on that question's line ("the first rule was kept: the later results gave no rule"); it does not go live, because a live answer adds a model call to every run and consent covers the visit only. Without consent to share the page nothing is recorded, and a frozen run or an existing lock makes no model call. A provider that does not read `evidence` still gets `sample`.

The rules that a question can have follow the kind of the step right before it, never what a visit saw, so a frozen run and an uploaded lock verify without a visit. After a request or a plugin call the rule is an HTTP rule (version 1), after a WebSocket or gRPC step it is a version 3 rule (`domain: http`, `protocol: websocket` or `grpc`) and after a page step it is a page rule. A plugin call is a reply only when it returns text or a JSON object. Version 3 has the tests `json` and `text` (of any message, or of the message at `message`), `closeCode` for WebSocket, and `grpcStatus` and `trailer` for gRPC. The AI may keep a page rule (version 2) or a version 3 rule over a live answer only when the tape proves it on the marked entry, `ruleHolds` and the run-time evaluator share `evaluatePredicate`, and an engine that does not know version 3 refuses the lock.

After the visit ends, each question that AI chose a rule for is asked once more when a step ran after it. The request carries the whole tape with the same marked entry and, in `evidence.after`, the entries that ran after the question with their results. The final rule replaces the first one only if it is valid, can be chosen and gives the same answer on the marked entry as the first rule; otherwise the first rule stays. One case is different: when the model now answers the marked entry differently (`now`, or the final rule's own answer without it), one of the two rules is wrong and nothing in the compile can tell which. Then neither is stored. The question is answered live under the usual `authorizeRuntimeControl`, and without that permission the compile fails and writes no lock. It costs at most one model call per question and none when nothing ran after the question, when a lock answers, or without consent to share the page. Nothing is sent to the target again and no step is asked again: the compiler makes the hashes again from a journal of the chain (source hash of each step and question, then the digest of each output that the next hash extends) with the final rules and the recorded outputs, so the lock verifies with `--frozen` like any other.

Before it chooses, the compiler of a question may reply with a look instead of a rule: `{"look":"dom"}` (a part of the DOM, `css` and `part` narrow it), `{"look":"image"}` (a masked screenshot, only for a provider that reads images), `{"look":"call","ref":2}` (step 2 of the tape, uncut) or `{"look":"probe","probe":{"kind":"scroll"|"hover"|"open"|"get","target":"…"}}`. MiniPerf serves it from the visit, masks it like the page, and asks the compiler again with the result. A question has at most 6 looks. A refused look counts, and the line of the compile report names the number of looks and of refused probes. After the sixth the question is answered live. With page sharing off no look is served. A probe runs in a browser context of its own, created from the `storageState()` of the visit's context with the same options (user agent, viewport, extra headers, HTTP credentials, certificate setting, locale, time zone) and closed on every exit, so neither the cookies nor the local storage of the visit can change; if the driver cannot open a second context, one probe runs in the visit's context with its cookies restored afterwards and every later probe of that visit is refused. It adds nothing to the tape. Every request in that context that is not a GET is aborted, and so is every navigation that leaves the approved origins or whose path names an action: the decoded path, in lower case with `-`, `_`, `.`, spaces and `/` removed, contains `logout`, `logoff`, `signout`, `signoff`, `purchase`, `addto`, `cartadd`, `subscribe`, `approve`, `reject`, `decline`, `revoke`, `refund`, `archive`, `destroy`, `disable`, `deactivate`, `delete`, `remove`, `cancel`, `confirm`, `checkout`, `placeorder` or `ordernew`, or a segment starts with `buy`, `pay`, `send`, `accept`, `clear`, `empty`, `trash` or `reset` (`namesAction` in `src/journey/question-look.ts`; over-refusal is accepted). `get` and `open` follow only a link that a DOM shown to the compiler contained (with its path, not its query), and `open` otherwise clicks only a `summary`, an element with `aria-expanded` or a tab that is not a link or in a form. The guard on the probe's context also covers every popup that the page opens. After each probe the address of the main tab of the visit must be unchanged, otherwise the compile stops with an error. The `ref` of a `call` look is the number in the entries that the question showed (a tape longer than 256 entries is shown from its nearest 256). Residual risk: a GET can still have a server-side effect that the path list does not name, so give a compile a test account and not production data.

At run time the engine reads the reply of the step right before the question, whatever the plan is, and not the plan's kind: a request in a `journey` plan, a WebSocket step, a gRPC step and a plugin call each leave evidence next to the response of a request (`HttpRuntimeEvidence`), built with the same echo protection (`collectEchoes`; `protocolEvidence` and `toolEvidence` in `http.ts`). A fixed rule is evaluated by `evaluatePredicate` on that reply, the shape that the tape gives it (`replyOf`). A live answer sees the masked reply through `evaluateApiControl`, under the same approval, budget and limits as after an HTTP request; the model sees the messages as a body, and the close code and gRPC status only reach a fixed rule. In a `journey` plan the control node of such a question has `evidence: 'http'` (an additive value of `controlVersion` 1). A native HTTP driver or a native browser driver cannot read it and refuses the question at plan time naming the driver.

During compilation the engine associates each retained runtime step object with its expanded source path. The stable step ID uses the SHA-256 digest of the JSON array `["miniperf-runtime-v1", scenario, path, mode]` prefixed with `mp-`. Here mode is the runtime action such as `read` or `assert`. A prompt edit can retain the same ID. Always bind decisions to the reviewed revision and the individual invocation too. The ID carries no permission to launch or evaluate a step. See [runtime receipts](../site/guides/loop-items.md#match-runtime-decisions-to-yaml).

The HTTP transport owns [read retries](../site/guides/protocols.md#retry-a-busy-http-endpoint). Planning checks expanded steps before dispatch and the transport checks resolved values again. Live compilation and measured replay use the same request function. Each retry discards the interim body before applying cookies or extracting data, prepares fresh tracing headers and keeps redirect restrictions in force. Redirect and retry limits are independent. The timeout signal is shared. The terminal and SDK receive one logical request sample with the final verdict. Count target traffic separately when measuring load.

For built-in HTTP requests MiniPerf times each request with a monotonic clock, ending when the response headers are available. It sums those intervals and rounds once when it selects a terminal response, before reading its body. A manual redirect is terminal. A followed redirect contributes to the sum only when the chain reaches a terminal response. The interval includes client queuing and connection setup. It cannot identify DNS, TLS or body transfer durations individually. The saved reader checks latency units and rollups, accepts older rows without latency and leaves the portable report projection unchanged.

## Trace an approved HTTP assertion through MCP

For [local HTTP assertions](../site/guides/agent-debugging.md#check-a-local-api-response-with-a-model), `journey_http_ai_debug` takes the same workspace path and schema version as `journey_debug`. The server binds the fixture and model to distinct loopback origins at startup. The assistant service reads the file again after approval and checks a digest covering the path, source, dependencies, reviewed GETs, questions, limits and model destination.

The debugger rebuilds a single-user HTTP plan from the approved fields. It disables cookies and redirects and derives assertion IDs from the scenario and step positions. It invokes the shared journey engine without loading or writing a compilation lock. The execution deadline is 60 seconds. Each model call has a 15-second timeout. Request samples count target traffic, while runtime receipts count model decisions and negative assertions. The tool removes its temporary results directory and returns a summary without response bodies.

## Check a local run against a reviewed project

With `projectRevision`, [`runJourney`](../site/guides/exchange.md#pin-a-local-run-to-a-project-revision) compares the portable manifest before planning and after preparation. A matching local frozen run creates a fresh results directory and writes `project.revision` before execution. The `externalReport` reader reads the optional pin with the same file identity and change checks as the metrics. CLI and MCP compare it to the selected snapshot before uploading. The server still receives the original external report format. Older results and runs without a pin need manual revision checks. A local file cannot prove execution or protect against deliberate editing.

## Follow a cloud transfer through MCP

The stdio host fixes the origin, account, project, name and token variable at startup. The CLI and agent use the same cloud transport, bundle validation, restoration and report aggregator. The transport rejects redirects. The destination appears in the preview and confirmation. Tool inputs cannot change it.

1. `cloud_preview` loads the selected remote snapshot and resolves local paths through the assistant workspace. It returns counts, revision identifiers, the destination and a report digest when applicable. It keeps one session-local approval record with a random ID, a five-minute deadline and the serialized summary.
2. `cloud_apply` consumes the ID before asking the client for consent. The server compares fresh state to the approved summary both before and after the prompt. Concurrent calls cannot use the same approval. A cancellation during confirmation prevents dispatch.
3. The final comparison and write use the same in-memory bytes. Push passes the reviewed base hash and sequence to the API. Pull reconstructs into a new private directory and checks its revision. Report upload uses the selected revision and a digest over the external aggregate. The client receives the receipt without raw evidence or source.
4. A lost response can leave the outcome unknown. Inspect the destination before retrying. Repeating an unchanged push leaves the head alone. Duplicate report submissions return the existing receipt. A second pull must use a fresh directory.

The [agent walkthrough](../site/guides/agent-cloud.md#share-projects-from-an-editor-agent) uses the matching development API. Source is visible to the destination project’s editors. Descriptive metadata such as filenames is visible to the client during approval. Review the project before authorizing transfer.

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

## How nested flow pins keep their source identity

[The flow resolver](https://github.com/MaxoPerf/miniperf/blob/9b1138eba53107e7a4128ab3c779d31a034d54c3/src/journey/flows.ts) uses the same lookup for journey and native API expansion. External pins are exact strings mapped to source bytes and a SHA-256 digest. Inside `scheme://source/path`, a short flow name starts at `flows/` under that source. Relative calls and Markdown paths start in the parent directory. The resolver normalizes dot segments within that source and rejects paths that leave it. Explicit external references can switch sources. Page bindings belong to the host project, so a scenario can update its local page map independently. Only the snapshot hash and content hashes become physical names under `flow-snapshots/`.

## How the compiler reviews reusable targets

[Live page suggestions](../site/guides/page-map.md#find-an-existing-target-before-adding-one) use a separate dependency reader with the same project boundary, digest checks and YAML limits as flow expansion. The reader consults already resolved pins first. In a frozen flow snapshot it skips maps absent from the snapshot. Otherwise it can read additional declared local files. A missing or malformed local file can therefore stop a requested review before the browser starts.

The live driver inspects each eligible AI click before dispatch. It matches page patterns against the current URL and title locally, then emits only the sanitized suggestion and matching names. It compares selector data without executing selectors from the review catalog. For exact and overlapping candidates, the stamp is SHA-256 over JSON-encoded top-level locator entries sorted by key. Ordered fallback arrays retain their order. A label hint carries no stamp.

An agent can compare a reviewed stamp with `planJourney(file, {explain: true})` under `pageUses` after the author accepts the binding. Check the scenario, target and step path as well. A matching stamp only identifies the selector definition. Run the journey again to verify the intended element still responds. The ordinary lock includes only dependencies used by the journey.

When you [bind a compiled AI action](../site/guides/page-map.md#bind-an-ai-action-to-a-page-map), flow expansion resolves the named element before validating the alternative. The resolver records the same path and stamp used for an ordinary browser step. It checks the locator independently so a page file cannot supply an expected value, input or hook. The action validator then checks the operation against the declared AI intent. Runtime mode retains the source and dependency checks and strips the inactive action before evaluation. The [repair example](../examples/api/journey/repair.mjs) changes only the compiled Buy selector while keeping the neighboring Cancel step and the AI resolution intact.

### The browser pass

The visit of an HTTP question needs no flag: `cli.ts` asks one question that names the visit (`visitOrigins` in `api.ts` gives its origins) or takes `--allow-generated` without a terminal, and sets `live` for `compile` and for the compile inside `run`. A native executor, an offline project, `--frozen`, `--preview`, a tunnel and `--no-share-page` make none. If the browser of a visit cannot open a second context, one probe runs in the visit's own context with its cookies put back and every later probe is refused.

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

## Native journeys and adapters

A native journey runs inside one engine process. Every step is a typed action, and a single per-user abort signal cancels it. The engine does not start a legacy runner, generate Python or drive Selenium.

Adapters are separate. An adapter wraps an external tool such as k6, JMeter, Locust or pytest, and it reports through the same pipeline. A journey reaches an adapter only through a `call` step or an `execution[].executor` entry. Adapter results map to the journey outcomes `passed`, `failed_assertion`, `failed_error_code`, `skipped`, `timed_out` and `uncertain`. The engine never reads an adapter's native report format directly.

`test/journey-native-purity.test.mjs` checks the boundary. It walks the engine's import closure and fails when a legacy runner, Python or Selenium module appears.
