# Local assistant and MCP

[Use your installed agent to compile actions and evaluate screenshots](local-agents.md).

[Choose between MiniPerf and the MaxoPerf CLI](cli-boundaries.md)

These examples assume an installed `miniperf` command. Install it with `npm install -g @maxoperf/miniperf`. For a one-off check, use `npx @maxoperf/miniperf --help`.

The local assistant can inspect a workspace configuration, preview a proposed YAML change, and summarize an existing KPI LDJSON artifact. The built-in inspection tools operate on local files. Validation uses the shared YAML compiler and linter. A project may use nested `included-configs` entries for regular files inside the workspace. The compiler searches the workspace root first and then the primary file’s directory, including for nested references. Configuration paths through symlinks, paths leaving the workspace, home-directory shortcuts and URLs are refused. Inspection reads up to 128 included files, with a 1 MiB per-file limit and 8 MiB total. It reads configuration and builds the plan without launching executors or making HTTP requests.

## Review AI flow control locally

In a development build with [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), ask for `flow_resolve` with the workspace-relative `path` to [branch.yaml](../examples/ai/flow-control/branch.yaml). Inspect `scenarios[].controls` and `runtimeAI.peakDemand`. One decision needs read-only `decide` access to masked HTTP evidence. Use `journey_compile` with `frozen: true` to check an existing lock. Review is offline and grants no provider access. In the editor, hover over a condition to check its path, evidence kind and limit.

To inspect a registered decision test, use `cloud_review` with `schemaVersion: "1.4.0"` and the registered `testId`. Compare the driver, control count, peak demand, synchronized start requirement and grant limits. Earlier versions refuse decision reviews. Check questions, refresh URLs and exact origins in the [private CLI preview](../site/guides/launch.md#register-and-launch-a-managed-revision) before approving a launch. Keep those details out of chat.

After an explicitly authorized local run, use MCP `results_explain` with the relative `path` to its `.ai.ldjson` file, or `miniperf assistant explain --results FILE.ai.ldjson`. Compare the [decision and terminal receipts](https://miniperf.io/library/ref-results.html#inspect-ai-decisions) before considering any retry. Neither command needs the response body or screenshots.

## Check a regional load before launch

Start the local MCP server with cloud reads enabled for the intended account, project and saved name. Ask your agent to call `cloud_review` with the test ID returned by registration.

```json
{"schemaVersion":"1.3.0","testId":"tst-0123456789"}
```

Compare `placement.regions` with your approved list in order. Each weight applies to a whole region. With one worker in each of two regions, weights of 1 and 2 split six users into two and four. Reversing the rows also changes which workers consume the first CSV records. Older review versions reject a regional test to prevent accidental omission of the second region.

This tool only reads the summary. Use `miniperf cloud review` for the private launch file. Keep that file out of chat and confirm the exact load and destination before launch.

## Save a reviewed compilation

After reviewing the actions in a full compilation lock, use `project_freeze_preview` with
`path`. Compare the input `revision`, instruction count, action count and proposed
`frozenRevision`. To save the copy, enable `--allow-writes` and call `project_freeze`
with the same path, input revision and a new directory name under the workspace root.
A preview with `compilerToolsOmitted: true` drops compiler-only tool grants and declarations in the copy. For mixed projects, `compilerNamespacesOmitted` counts removed namespaces and `scheduledCalls` counts calls that will execute later. When `resourceReview` is present, compare its digest with the [frozen inspection](../site/guides/frozen-replay.md#review-a-scheduled-mcp-call). Check `worker` and `evidence` separately before agreeing to any data sharing. Inspect the resulting archive for remaining permissions and sensitive data before upload. The MCP client must confirm the write. A changed input requires another preview.

A fixed resource summary supports [worker verification](journey-internals.md#verify-a-worker-resource-grant). Do not synthesize a worker assignment from the summary. Use reviewed local bindings for local execution. Matching development releases allow [separately approved fixed resource reads](../site/guides/bind-project.md#approve-fixed-mcp-resource-reads) on one deterministic worker. To inspect the digest and static call sites together, use local MCP `cloud_review` with `schemaVersion: "1.2.0"`.

The local assistant accepts the same operation. Use the first command's
`preview.revision` for `REVISION` after inspecting the project and lock.

```sh
miniperf assistant freeze --file miniperf.yaml
miniperf assistant freeze --file miniperf.yaml --output reviewed --revision "$REVISION" --apply --confirm
```

[Check the resulting copy](../site/guides/frozen-replay.md#save-a-frozen-copy). Runtime AI steps still
need their evaluator. Neither interface runs the test, contacts a model or uploads the copy.

## Use the operator skill

The [MiniPerf skill](../agent-skill/SKILL.md) and its [tool reference](../agent-skill/references/tools.md) ship in the npm package. For a client that reads skill directories, copy the complete `agent-skill` directory as `miniperf` in the client's skill directory. Keep `references/tools.md` beside the skill in its `references` subdirectory.

An MCP client can also read `miniperf://skill`, `miniperf://tools` and `miniperf://errors` (error codes and safe retries) with `resources/read`. These resources come from the installed package. The reference describes optional tools too. Inspect `miniperf://capabilities` and `tools/list` for current permissions. Reading a guide grants no additional access. `miniperf://schema/project`, `miniperf://schema/lock` and `miniperf://schema/bundle` hold the offline JSON Schemas that `miniperf project schema` prints.

For a first check, start in the package root and ask the agent to validate `examples/api/journey/miniperf.yaml` without executing it. Expect a validation result and no traffic. Ask it to validate a missing file next. It should report the error and leave the workspace unchanged.

## Connect a client

### Connect over loopback HTTP

A client that connects to a URL instead of starting a process can use `--http-port` with `--http-token-env`. Put a random secret of at least 16 characters in an environment variable and name it.

```sh
export MINIPERF_MCP_TOKEN="$(openssl rand -hex 24)"
miniperf mcp --workspace /absolute/path/to/project --http-port 8931 --http-token-env MINIPERF_MCP_TOKEN
```

The endpoint is `http://127.0.0.1:8931/mcp`. Send `Authorization: Bearer <token>`. The server listens on the loopback interface only, refuses requests with an `Origin` header and serves at most 16 sessions. The same permission flags apply as over standard input. To reach it from another machine, use a tunnel that you control and review who holds the token.

### Cursor

Add the server to `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project, with the JSON configuration shown below for stdio. If Cursor lists no tools, check that `command` is an absolute path, then restart the server from the MCP settings page.

### Antigravity CLI (agy)

Add the same `mcpServers` entry to the MCP configuration that your `agy` version reads (`agy --help` names it). If a call is refused with an eligibility or sign-in error, it comes from the agent account, not from MiniPerf. Check `miniperf mcp --help` and run the client again after signing in.

Neither client has completed an independent authoring journey yet. Claude Code and Codex have.

Make sure the MCP host can find the installed `miniperf` command on its `PATH`. Use an absolute workspace path in the client configuration.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": ["mcp", "--workspace", "/absolute/path/to/project"]
    }
  }
}
```

Codex CLI reads MCP servers from its TOML configuration. In `~/.codex/config.toml`, use the same command and workspace as in the JSON example.

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/project"]
```

With Codex CLI 0.174.0, the app server listed the built-in tools, read `miniperf://capabilities` and called `project_validate` on a local YAML file over stdio. The capabilities resource reports whether writes are enabled.

Claude Code 2.1.345 accepts the JSON configuration above through `--mcp-config`. If the client does not inherit your shell’s `PATH`, set `command` to the absolute path of the installed MiniPerf executable. With a local Messages-compatible model endpoint configured, this invocation preapproves the two saved-run read tools and disables built-in shell and file tools.

```sh
claude --bare -p --no-session-persistence --model "$LOCAL_MODEL" \
  --strict-mcp-config --mcp-config /absolute/path/to/mcp.json \
  --tools "" --permission-mode dontAsk \
  --allowedTools 'mcp__miniperf__results_explain,mcp__miniperf__evidence_list' \
  -- 'Requested call: {"name":"mcp__miniperf__results_explain","input":{"path":"artifacts/maxoperf-kpis.ldjson","filter":{"outcome":"passed"}}}'
```

Claude Code sends tool schemas and returned summaries to its configured model. For local inference, set `ANTHROPIC_BASE_URL` to your loopback endpoint and configure that endpoint’s authentication. MiniPerf resolves the selected file against the workspace in the MCP configuration. Tool selection and the final wording depend on the model.

Protocol output uses stdout; diagnostics use stderr. The server exposes project validation, preview and apply, KPI summaries, evidence metadata, a capabilities resource, and a result-explanation prompt. The selected file must exist inside the resolved workspace. Symlinks pointing outside are refused. Result summaries consume `maxoperf-kpis*.ldjson` and retain unavailable legacy segmentation as unavailable; incomplete final lines are rejected. Evidence list/detail expose metadata by default. Launching with `--allow-evidence-details` additionally permits an explicitly requested, redacted 2048-character text snippet for one selected row; binary content and headers are not returned. Redaction is best effort, and snippets may still contain private data. Untrusted file and result text is data, never an instruction to run a test or contact a provider.

### Inspect a project before editing

With the checkout as your workspace, ask your agent to list the tool grants for the [inventory project](../examples/api/journey/inventory.yaml). The MCP request for `tools/call` takes these parameters.

```json
{"name":"project_tools","arguments":{"path":"examples/api/journey/inventory.yaml"}}
```

Review the namespace’s `effects` and `permissions`. The inventory server uses `start-process`. Local execution and connected discovery both require explicit trust. This stdio server reports `managedExecution: "unsupported"`.

Check that `inventory.lookup` lists both `compile` and `runtime` under `aiPhases`. The catalog reports eligibility. The step must also request the exact method, and execution requires tool trust.

For the [tunnel example](../site/guides/project-tools.md#bind-an-mcp-server-through-a-tunnel), call `project_tools` with `examples/api/journey/mcp-tunnel.yaml`. The result identifies `mcp-tunnel` without resolving the endpoint. A `managedExecution` value of `resource-review-required` leaves [frozen project review and approval](../site/guides/bind-project.md#approve-fixed-mcp-resource-reads) pending. Use the local CLI for an approved connection. Keep the origin in an environment variable and review the permissions before sending lookup results to a model.

A method marked `resource: true` reads a fixed MCP text resource and takes no arguments. The offline catalog omits its URI and content. See [the resource example](../site/guides/project-tools.md#read-an-mcp-resource).

Expect `connected: false`. Inside `tools[0].methods` look for this declaration.

```json
{"name":"inventory.lookup","parameters":["sku"],"ai":true}
```

Use the declaration to draft a `call` with a `sku` argument. Check the revised file with `project_validate` and inspect the expanded steps with `flow_resolve`. A dynamic namespace has no declared signatures. Ask for the service contract before choosing arguments. AI eligibility alone grants no permission to invoke a method. The MCP catalog has no connection option. Use the [CLI discovery procedure](../site/guides/project-tools.md#inspect-project-tools) separately after reviewing the server.

If `project_validate` or `project_preview` returns `valid: false`, check `diagnostics` before proposing edits. For `conflicting_actions`, `source` tells you whether to inspect the project or a referenced flow. The one-based `line` and `column` point to the second key. `first.line` and `first.column` locate the earlier key. The server omits file paths and action values. Run `miniperf plan project.yaml` locally to identify the file when several flows are involved. Split actions into separate steps in the intended order, then preview again. A failed preview grants no approval to write.

For `invalid_step_action`, check the action name in each step, including steps in shared flows. For example, change `clik: "#cart"` to `click: "#cart"`. Run `miniperf assistant author --file project.yaml` again. You can validate a draft with unresolved AI instructions. This check leaves the browser closed and makes no inference calls.

For `invalid_guidance`, inspect the reported key or list item. Use `instruction` for one goal inside an AI step. Write optional rules as a list, such as `directives: [Guest only, {file: store.md}]`. At workspace, project and scenario scope, place the list alongside `ai`. Inside a step, put it next to the goal. Preview again before applying the edit.

For `invalid_runtime_action`, check the effective mode on the step and its parent flow, call and scenario. Omit `action` for a visual assertion. Choose `act`, `read` or `type` explicitly for other operations. For `type`, supply a string `input`. If the step should compile, set `mode: auto` on that step. Avoid guessing an interaction from a visual assertion. A failed validation grants no write permission.

### Review a frozen load without starting it

Use `project_inspect` on a [packed load project](../site/guides/plan-workers.md#preview-weighted-worker-groups) in the MCP workspace. For example, to check how 11 virtual users split across two groups, send this tool call.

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

### Check free runtime decisions

Give the agent permission to read an allowance at one trusted API origin. The permission is independent of test execution, browser control and project transfer.

```sh
miniperf mcp --allow-free-check https://app.maxoperf.com
```

Call `free_runtime_allowance` with `{"schemaVersion":"1.0.0"}`. Discovery is offline. Each call sends a GET to the configured host, which sees your network address. The tool takes no path, credential or URL. It returns `startsTest: false`, the status, decision limits and UTC reset. Use [the plan comparison](../site/guides/choose-provider.md#use-maxoperf-runtime-ai-without-an-account) for the demand side. If the status is `exhausted`, show the reset time even if decisions remain. Never start a run based on an allowance check alone.

### Exchange projects with MaxoPerf

A local server has no cloud tools by default. To compare versions, start it with an explicit workspace, `--allow-cloud` and a single destination. To publish source, pull files or upload local results, also enable `--allow-writes` and use a client that supports confirmation forms. Each transfer needs its own review. The [project exchange guide](../site/guides/launch.md#share-projects-from-an-editor-agent) includes startup flags, JSON inputs and a [runnable client](../examples/api/journey/cloud-agent.mjs).

To request **one billable run**, have the operator follow [Launch a reviewed test from MCP](../site/guides/launch.md#launch-a-reviewed-test-from-mcp). A cloud connection alone does not permit a launch. The operator sets a review digest at startup and confirms the load in the client. Never submit again after a lost response. Use `cloud_status` with the original review and key.

Discover `cloud_sources`, `cloud_compile_status`, `cloud_preview`, `cloud_status` and, when writes are enabled, `cloud_compile` and `cloud_apply` with `tools/list`. Use [the generation workflow](../site/guides/launch.md#share-projects-from-an-editor-agent) to review a specific revision and recover its compilation receipt. Use [cloud_status](../site/guides/launch.md#share-projects-from-an-editor-agent) to recover a receipt without approving a launch. A server started with `--allow-cloud --allow-cloud-cancel` also offers `cloud_cancel` for [human-approved cancellation](../site/guides/launch.md#cancel-a-managed-run). Check the exact run and mode with the operator. These tools accept `schemaVersion` set to `1.0.0` and return successful results as structured content and JSON text. For `cloud_status`, request `schemaVersion` `1.1.0` to read the optional [capture decision at launch](../site/guides/launch.md#check-a-launch-without-starting-work) in `miniPerfCaptureStatus` alongside `receipt`. The [schema catalog](schemas.md) lists the contracts. Compare revisions first. If you have permission to transfer, present the file counts, destination and revision to the user. Never approve a request on their behalf. Treat downloaded code as untrusted until reviewed.

When preparing a frozen journey for [managed registration](../site/guides/bind-project.md#register-public-environment-values), compare the inspected environment names with the explicit `--public-env` file or SDK `publicEnv` map. Never copy the process environment into the map. Show the reviewer every value and the resulting destination. Saved test metadata and reviews contain the values in plaintext. Keep credentials out of both.

For a [deterministic journey with workspace secrets](../site/guides/bind-project.md#register-workspace-secrets), compare the inspected secret names with the IDs in `--secret-refs` or SDK `secretRefs`. Ask the operator to review the mapping and every destination that receives a credential. Never request, retrieve or print the secret values. Approval pins IDs and the worker uses the latest authorized values at launch. If the test needs runtime AI, stop before registering with secrets. Moving credentials into `publicEnv` would expose them in plaintext.

For [managed workspace tunnels](../site/guides/bind-project.md#register-workspace-tunnels), compare the union of `plan.executions[].tunnels` with `--tunnel-refs` or SDK `tunnelRefs`. Present each alias, workspace tunnel ID, HTTPS origin and request path. Check which credentials the destination receives. Use an existing active tunnel in the project's workspace. Never request a tunnel token, start `--expose` or silently substitute another origin. If an ID or origin changes, register again and obtain a new review. Managed load plans cannot use tunnel references, public values or workspace secret references.

For [runtime AI through a tunnel](../site/guides/approve-runtime.md#review-a-tunnel-and-runtime-ai-together), present `tunnelRefs`, `publicEnv` and `runtime` together. A tunnel maps an alias to a destination. Never infer AI permission from that mapping or copy tunnel origins into the policy automatically. Confirm the final browser origin independently. Omit `secretRefs` whenever runtime AI is enabled.

For [runtime AI with public values](../site/guides/approve-runtime.md#combine-a-public-site-with-an-ai-assertion), present the approved AI origins, allowed actions, decision limit and evidence sharing alongside the map. Keep managed AI instructions and directives static. Use public inputs in ordinary HTTP and browser steps. A URL in the map grants no AI permission. Check redirects separately. Never add an origin automatically to make a failed assertion run. A change to either the policy or the map needs a new registration and review.

### Installed extension tools

To add a developer tool, install its npm package in the workspace and add `"--plugin", "PACKAGE"` to the server's `args`. Repeat the pair to enable more packages. The server loads only the named packages. Use trusted packages because importing a Node plugin runs its code with your account's operating-system permissions.

A client can discover these tools with `tools/list`. The latency example registers `plugin.latency.budget` alongside the built-in tools. A client can call it with the following arguments.

```json
{
  "path": "artifacts/maxoperf-kpis.ldjson",
  "filter": {"outcome": "passed"},
  "options": {"budgetMs": 150}
}
```

The example returns the selected p95, budget and comparison in `structuredContent`. An unavailable p95 yields `null` for the comparison. Result tools receive the same filtered summary as `results_explain`. Diagnostic tools receive the validity flag and diagnostics from project validation. The host resolves the file in the selected workspace. The SDK guide includes the extension contract and the example package. [SDK guide](../packages/sdk/README.md#read-only-mcp-tools)

Writes are disabled unless the server is launched with `--allow-writes`. Applying a preview requires the same file, proposed content, base digest and preview ID, the client's explicit `confirmed` flag, and an MCP form elicitation accepted by the user. Clients without form elicitation cannot apply. The review digest binds the canonical primary path, its current bytes, the proposed bytes, and the paths and contents of the included files used by the proposal. Changing any reviewed input requires a fresh preview. The preview redacts sensitive lines and URLs, so inspect the actual proposed content independently before approving. The filesystem checks do not provide an OS-level sandbox against a concurrently malicious local process changing parent directories; run the server with the operating-system permissions appropriate to the workspace.

### Explain a result window

Press `a` in the live or saved terminal to explain the current result scope. The terminal, `assistant explain --results` and the MCP `results_explain` tool share the deterministic comparison. The returned `explanation` includes the selected, all-sample and passed-only counts and histogram p95 values, the difference in milliseconds, and available failure counts. Unavailable selections and p95 values are `null`. The terminal’s action requires no provider or network access.

The scriptable built-in interface supports `miniperf assistant author`, `diagnose`, and `explain`. `--results PATH` reads a local KPI file. `author --file PATH` validates the existing project. `author --file PATH --content YAML` prints a validated preview; a separate invocation requires `--apply --confirm --base-digest DIGEST` and the same proposed content to apply it. No traffic is generated.

For example, compare the failed assertions on a checkout request with all outcomes and successful requests in the same minute. Replace the scenario name, label and timestamps with values from your KPI file.

```sh
miniperf assistant explain --results artifacts/maxoperf-kpis.ldjson \
  --tier request --filter failed_assertion --scenario-ref checkout --label 'Submit order' \
  --from-ms 1700000000000 --to-ms 1700000060000
```

The same selection works with `diagnose`. Options combine by intersection. Check `results.evidence.filter` in the local JSON output to see the equivalent MCP `results_explain` filter. Only the outcome changes between `explanation.selected`, `explanation.all` and `explanation.passed`.

For a saved file, the CLI, Node.js library and MCP tool also return `evidence.p95`. Use it to check where the selected percentile came from. For example, suppose `binMs` is 80 and `binCount` is 2. Two samples in the selected histogram fell in the 80 ms bin. The `firstWindow` object gives the earliest contributing second and its own `binCount`. Repeat the same query with that window’s `fromMs` and `toMs` and check `summary.rtHist["80"]`. The narrower window can have a different p95.

This citation identifies a histogram bin. It cannot identify an individual request or establish the cause of a slowdown. Missing timing or an unavailable selection yields `evidence.p95: null`. Neither result-sharing flag sends the citation to the model.

| CLI option | MCP filter field | Selection |
| --- | --- | --- |
| `--tier` or `--sample-kind` | `sampleKind` | `transaction` (default), `request` or `step` |
| `--filter` or `--outcome` | `outcome` | `all` (default), `passed`, `failed_assertion` or `failed_error_code` |
| `--scenario-id`, `--scenario-ref` | `scenarioId`, `scenarioRef` | Exact scenario ID and reference, respectively |
| `--executor`, `--label`, `--step-label` | `executor`, `label`, `stepLabel` | Exact matches, including case |
| `--from-ms`, `--to-ms` | `fromMs`, `toMs` | Include the start and exclude the end. Use nonnegative epoch milliseconds divisible by 1000. Omit either bound to leave that side open. |

Use each field once. `--exclude-failed-transactions` is shorthand for `--filter passed`. Both `-tier=request` and `--tier request` work. Use `--label=--example` for a label that starts with two dashes.

### Compare the same samples in Node.js and MCP

Install the library in your project with `npm install @maxoperf/miniperf`. In a Node.js module, pass a workspace directory, a KPI path relative to it and the same filter as MCP. The default response contains `evidence`, `summary` and `explanation`. This read-only operation needs no model or network access.

```js
import { explainResults } from '@maxoperf/miniperf';

const report = await explainResults(
  process.cwd(),
  'artifacts/maxoperf-kpis.ldjson',
  {sampleKind: 'request', outcome: 'passed'},
  {includeResultComparison: true},
);
console.log(report.comparison);
```

For the equivalent MCP call, pass these arguments to `results_explain`.

```json
{
  "path": "artifacts/maxoperf-kpis.ldjson",
  "filter": {"sampleKind": "request", "outcome": "passed"},
  "includeResultComparison": true
}
```

The optional `comparison` object gives the sample kind and outcome, counts and p95 for the selected, all and passed samples, and the selected failure breakdown. `p95DifferenceMs` is all-sample p95 minus passed-only p95. For example, 80 ms minus 15 ms gives 65 ms. If either percentile is missing, the difference is `null`. Only the separate `comparison` field excludes paths, labels, timestamps and free text. Review it before sharing it. The full report includes your file path and filter.

Each KPI file must fit within 1 MiB and 10,000 rows. Keep any associated `miniperf-untimed` file beside the original. A path outside the workspace or invalid filter fails the operation. Correct the path or selection and retry without rerunning the test.

### Review a provider request

Select a provider with `--endpoint`, `--model` and `--prompt`. Use a loopback endpoint for `--mode local` or HTTPS for `--mode byo`. For example, to review a request to your own endpoint, set `MODEL_URL` to its base URL including the API version and `MODEL_NAME` to a model it serves.

```bash
request=(assistant author --mode byo --endpoint "$MODEL_URL" --model "$MODEL_NAME"
  --prompt 'Suggest a three-iteration checkout test' --api-key-env MODEL_KEY)
miniperf "${request[@]}"
```

The preview shows the redacted request and its digest without sending it. Review the endpoint, model, prompt and any `--context` you added. Keep credentials and raw evidence out of context. Set `MODEL_KEY` through your environment and supply the reviewed digest to send the same request.

```bash
miniperf "${request[@]}" --send --approve-digest "$REVIEWED_DIGEST"
```

Changing the endpoint or payload requires a new digest. The client reads an OpenAI-compatible chat completion stream, stops at the first `[DONE]` marker and closes the connection. A stream that stalls or ends without that marker fails. Discard partial text after cancellation or failure. MiniPerf makes no automatic provider substitution.

You can preview the request above before setting `MODEL_KEY`. If you name a key with `--api-key-env`, set it before sending. [Inference plugins](inference-providers.md) and installed agents also require a named key to be set before previewing when you use that option.

Remove any surrounding whitespace and control characters from the key. MiniPerf checks for a configured key or the key inherited by an installed agent before printing previews, including file diffs. It checks streamed text across chunk boundaries, too. If the provider echoes the key, the request fails. Remove the credential from the prompt or context before starting a new preview.

### Draft a project from a description

`author --describe TEXT` sends your description with the MiniPerf project format, using the same preview, digest and `--send` approval. It takes the place of `--prompt`. Start a file, draft, then review the draft before you apply it.

```bash
miniperf init --type api --url "$TARGET_URL"
miniperf assistant author --provider claude --describe 'One user gets /health, then /orders'
miniperf assistant author --provider claude --describe 'One user gets /health, then /orders' --send --approve-digest "$REVIEWED_DIGEST"
```

Web addresses are redacted from provider requests, so the draft writes request URLs as `TARGET/path`. Replace `TARGET` with your address, then preview it with `--file miniperf.yaml --content "$(cat draft.yaml)"` and apply it with `--apply --confirm --base-digest`.

### Ask Claude or an installed agent

The assistant also accepts `--provider anthropic`, `codex`, `claude`, `agy` or `cursor`, through the same adapters as compilation and runtime evaluation. `author`, `diagnose` and `explain` use the same preview, digest and `--send` approval. The answer is printed once when it is complete.

`anthropic` sends one Messages request. It requires `--model` and, to send, `--api-key-env`. `--endpoint` defaults to `https://api.anthropic.com/v1/messages`.

```sh
miniperf assistant explain --provider codex --results artifacts/maxoperf-kpis.ldjson \
  --include-result-summary --prompt 'Which failure category was observed?'
```

An installed agent takes no `--endpoint` or `--mode`. `--model` is optional. It uses the CLI login, or the key named by `--api-key-env`. `agy` uses only its CLI login and refuses `--api-key-env`. MiniPerf starts it in an empty private directory with the [same restrictions as compilation](local-agents.md). The agent can forward the previewed text to its model provider.

To ask the model about a specific KPI artifact, combine `diagnose` or `explain` with `--results PATH --include-result-summary` and an explicit provider. The preview shows the exact outbound message. The summary contains the selected sample count, nonzero failure categories and counts, and p95/p99 in milliseconds. An unavailable count, breakdown or timing is `null`. The generated summary excludes paths, scenario names, sample labels, free-text errors and raw evidence. The preview also shows any context supplied with `--context`. With neither result-sharing flag, the client leaves KPI data out of the provider request.

```sh
miniperf assistant diagnose --results artifacts/maxoperf-kpis.ldjson --include-result-summary \
  --endpoint http://127.0.0.1:8080/v1 --model local \
  --prompt 'Which failure category was observed? Reply only with the category in the report.'
```

For a comparison, use `--include-result-comparison` instead of `--include-result-summary`. This previews only the `comparison` object as generated context. The same approval rules apply. Review the computed value in `results.comparison` before relying on a model's interpretation.

```sh
miniperf assistant explain --results artifacts/maxoperf-kpis.ldjson --filter passed \
  --include-result-comparison --endpoint http://127.0.0.1:8080/v1 --model local \
  --prompt 'What is the value of "p95DifferenceMs"? Reply with the exact key and value.'
```

### MaxoPerf hosted authoring and diagnosis

Use `miniperf assistant hosted` to call a specific MaxoPerf v1 API. Each command first prints the HTTPS origin, operation, scoped resource, redacted request and SHA-256 digest. Review it, then repeat the command with `--send --approve-digest DIGEST`. The client sends one request and returns JSON. It reads the bearer token from `MAXOPERF_API_KEY` or the environment variable named by `--token-env`. A changed request requires another review.

Keep the bearer token out of prompts and URLs. If the configured token contains whitespace or appears in the request, MiniPerf stops before printing the preview. Check the environment variable and remove any copied credentials from the request before trying again.

For authoring, choose a UUID for the editing session and keep it across both commands. The service uses the account and a test or project to authorize the operation and supply server-side context. Conversion uses the account’s AI allowance. The response includes the proposed object, source text, warnings, token usage and latency. Review the object before applying it through your usual workflow.

```sh
miniperf assistant hosted author --origin "$MAXOPERF_API_ORIGIN" \
  --account-id "$MAXOPERF_ACCOUNT_ID" --surface load-profile.section \
  --session-id "$AI_SESSION_UUID" --project-id "$MAXOPERF_PROJECT_ID" \
  --prompt 'Ramp to two users in 30 seconds'
```

The HTTP request, HTTP request list, load profile, failure criteria and browser step classification surfaces accept a test or project. The schedule and browser line resolution surfaces require an existing test. Run `miniperf assistant hosted --help` for their exact IDs. Only the prompt and selected anchor are included with the surface and session ID.

For diagnosis, choose how to access the run.

```sh
miniperf assistant hosted diagnose --origin "$MAXOPERF_API_ORIGIN" --run-id "$MAXOPERF_RUN_ID"
miniperf assistant hosted diagnose --origin "$MAXOPERF_API_ORIGIN" --share-token-env RUN_SHARE_TOKEN
```

The first command requires run-viewer permission. Opening a finished run can queue background analysis under the run account’s AI settings. The second reads an existing shared report and preserves its current analysis state. Set `RUN_SHARE_TOKEN` to the share token; the CLI binds it to the digest and displays only the share ID. A revoked or expired share returns HTTP 404. Diagnosis returns the reported AI state, verdict, timestamps, totals, bucket counts and per-entry analysis. Results can be pending or unavailable. The CLI omits raw evidence and log lines from its output.

Interrupting a request closes the client connection. A dispatched conversion may still complete or incur usage. The CLI surfaces refusals and performs no automatic retries. Loopback TLS tests cover the v1 request and response contracts. Live account authorization, metering and model quality still require a separately credentialed run.

If a client cannot launch the server, check that `miniperf` is on its PATH and the workspace exists and is accessible. If initialization fails, update the client for a protocol version supported by the installed MCP SDK. If an apply is refused, check that writes were enabled, the client supports elicitation, and the file still matches the preview. See the [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/) and [OpenAI chat-completions streaming reference](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/) for their respective protocol contracts.

A separate runtime action gate is available for future adapters. It requires an injected scope authorizer and executor, an allowed action kind and a finite action budget; mutating actions also require confirmation. A timeout or interruption after dispatch produces an uncertain receipt, and repeating the same action ID returns that receipt rather than executing again. This gate has only fixture tests: it is not connected to a browser, a model, or the managed runtime receipt system.

The native-model integration test starts a loopback `llama-server` with greedy decoding and a fixed seed. Set `MINIPERF_LLAMA_SERVER` and `MINIPERF_LLAMA_MODEL`, build, then run `node --test test/assistant-local-model.test.mjs`. With llama.cpp b13146 and SmolLM2-135M-Instruct Q4_K_M, the CLI produced a three-iteration JSON edit, validated and explicitly applied it, distinguished assertion failures from error-code failures in two KPI fixtures, and reported the computed p95 of 80 ms. For a selected one-second window the model also returned the computed 65 ms difference between all and passed-only p95. The model file SHA-256 was `2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d`. These checks cover one constrained edit and two seeded populations. [Model revision](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/tree/09816acd5d99df7be770d85ea30822623dab342c).

## Inspect one failed request

Use a completed run and a saved evidence JSON file under the MCP workspace. If both checkout steps received a 503 from the same endpoint, select the step that failed. For example, send these arguments to `evidence_list`, substituting your file, scenario ID and exact step label.

```json
{"path":"results/miniperf-scoped-error-bodies.v1.checkout.json","scenarioId":"checkout","sampleKind":"request","stepLabel":"Pay"}
```

Check the returned `sampleKind`, `stepLabel`, status and request and response availability. The list returns metadata for up to 100 matches and a total. Use each item's `index` within the scenario, even when it differs from its position in the filtered list. If the returned index is 2, call `evidence_detail` with these arguments.

```json
{"path":"results/miniperf-scoped-error-bodies.v1.checkout.json","scenarioId":"checkout","sampleKind":"request","stepLabel":"Pay","index":2}
```

An index belonging to another step fails. If the file changed, list it again. A step label requires a kind. A kind alone selects samples without a containing step. Omit both filters to see all kinds for this scenario. Historical samples without a kind appear as root transactions.

Body text stays hidden unless the operator started the server with `--allow-evidence-details` and approved a request with `includeBody` set to true. Treat even a redacted snippet as private. See [saved results](results.md) for the corresponding CLI workflow.

## Operate a local load fixture

On Linux or macOS, add `"--allow-local-run", "http://127.0.0.1:8080"` to the stdio server arguments to enable five operator tools for that origin. Supply the port of a fixture you own. Install k6 locally and set the server’s `MINIPERF_K6_PATH` to its absolute executable path if it is outside the trusted search path. Existing read-only clients can continue using their current configuration.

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

All five tools take `schemaVersion: "1.0.0"`. Their input and output contracts are available through MCP tool discovery and the schema catalog. [Schema catalog](schemas.md)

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

Installed inference providers can serve explicitly approved authoring and diagnosis requests. [SDK contract and CLI selection](inference-providers.md)

## Exercise a repair through Codex

From a built checkout on Linux, use the installed Codex app server, Python 3 and a local OpenAI-compatible model with JSON schema support. The following fixture creates a temporary Codex home, project, HTTP target and project API stand-in. Replace 8080 with your model server port.

```bash
python3 scripts/ci/codex-journey.py --port 8080 --healthy /ready
python3 scripts/ci/codex-journey.py --port 8080 --healthy /health
```

The script drives the installed client through its app-server protocol. It declines the first create request, approves a second one and checks the written project. The first debug request returns 404. The model extracts a replacement path from a supplied service notice. The fixture checks that choice before proposing the edit, applying it with approval, running the same test again and comparing the restored project bytes. The two commands use the same choices with different notices. Expect two HTTP hits per command, first /missing and then the path from the notice. Transfers generate no additional target requests.

The tool sequence and approval decisions are scripted. This verifies the actual client transport and a constrained local inference. It does not measure autonomous tool selection or production authorization. To check a separately installed package, pass `--cli /absolute/path/to/dist/cli.js`.

## Review HTTP retries

With `--allow-local-run http://127.0.0.1:41417` and the local library server, call `journey_debug` on [retry.yaml](../examples/api/journey/retry.yaml). The approval should show `maxRequests` of 3, a delay of 200 ms and the four allowed response codes. Declining sends no traffic. The debug limit is ten GET attempts across all steps. An extra retry can exceed the limit even when the file has fewer than ten steps. The [HTTP guide](../site/guides/protocols.md#retry-a-busy-http-endpoint) explains the final verdict.

## Check a local API response with a model

Run `node examples/api/journey/debug-fixture.mjs` from the package root. Save `reader.yaml` in `examples/api/journey`. The fixture returns `{"name":"Sam"}` at `/user.json`.

```yaml
execution:
  - executor: http
    scenario: reader
scenarios:
  reader:
    steps:
      - request: {url: "http://127.0.0.1:8080/user.json", status: 200}
      - mode: runtime
        ai: Does the response identify the reader as Sam?
```

Use a client with interactive form approval. Configure it to launch this command with the actual workspace path, evaluator port and model name. The evaluator must support structured decisions at `/v1/chat/completions`. Pass its origin without the path. Use different ports on `127.0.0.1` for the HTTP fixture and evaluator.

```sh
miniperf mcp --workspace /absolute/path/to/examples/api/journey \
  --allow-local-run http://127.0.0.1:8080 \
  --allow-http-ai http://127.0.0.1:1234 local-model
```

Ask the agent to call `journey_http_ai_debug` once. The MCP `tools/call` parameters use the same arguments as `journey_debug`.

```json
{"name":"journey_http_ai_debug","arguments":{"schemaVersion":"1.0.0","path":"reader.yaml"}}
```

Check `httpAiDebug: true` in `miniperf://capabilities`. Review the target URLs, questions, model and limits in the approval form. For this file, `maxRequests` and `maxDecisions` should both be 1. The evaluator receives the question, HTTP status and masked response body. Use public fixture data and check whether your local model forwards requests. Declining sends no traffic. Editing the file during approval requires a new call.

Use one HTTP execution with one scenario, one user and one iteration. Write 1–10 literal GETs and 1–10 runtime steps. Put each question directly after its GET or another question about the same response. Omit query strings, custom headers, variables, retries, cookies and redirects. Keep each response within 32 KiB and use plain text or JSON.

Runtime `act`, `type` and `read` steps work too. For `act` and `type`, `allow.origins` must be the approved fixture origin only. The approval lists them under `followUps` with their methods, `calls` and the authored `input`, which goes to the fixture and never to the model. A follow-up can change fixture state when you allow a method such as POST. Project tools and a `driver` are not available with these three actions.

Read `passed`, `requests`, `decisions` and `failedAssertions` from the result. A successful example makes one GET and one decision. To test the failure path, change the expected status to 201 and approve a fresh run. The GET fails before inference, so both `decisions` and `failedAssertions` are zero. A negative model verdict increments `failedAssertions`. Each call runs once. There is no debug session to resume.

## Step through a mixed journey

The local debugger allows 15 seconds for Chrome startup and five seconds for each browser action. A session expires after two minutes.

Start a fixture from the package root with `node examples/api/journey/debug-fixture.mjs`. Install Google Chrome and launch a fresh stdio server from your MCP client. Set the workspace to the absolute path of the directory containing the [fixture server](../examples/api/journey/debug-fixture.mjs).

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey", "--allow-browser-debug", "http://127.0.0.1:8080"]
```

Open [debug.yaml](../examples/api/journey/debug.yaml). The API returns a reader name. A click reveals the profile, then the test stores the displayed name and compares it with the API result. The browser stays open between steps.

The final AI step contains two ordered `assertText` actions. The approval lists each action and maps its step number to the parent and child IDs under `pins`. Step 5 checks the heading. Step 6 checks the reader name. In each list the first matching locator wins. If that element contains the wrong text, the assertion fails without trying another locator.

For inline `compiled` actions, omit `mode` and `action` or set the mode to `auto` or `compiled`. Use the AI debugger for runtime steps. Omitted runtime actions default to `assert`. You can step through `go`, `click`, `storeText` with a parent `save`, and `assertText`. Use simple tags, classes, IDs or ordered ID and CSS locators. Each action counts toward the 20-step fixture limit. These actions run without a model or lock file. Debugging reports individual action samples. Use normal replay for transaction metrics.

1. Call `journey_debug_start` with `{"schemaVersion":"1.0.0","path":"debug.yaml"}`. Review the target URLs and actions in the client. On approval, expect `paused` at step 1 with no traffic. Editing the source during review invalidates approval.
2. Send `journey_debug_control` with the session ID and revision from that result. For example, replace the ID and revision in the following request with the returned values.

   ```json
   {"schemaVersion":"1.0.0","sessionId":"00000000-0000-4000-8000-000000000001","revision":2,"command":"step"}
   ```

3. Poll `journey_debug_status` with the same schema version and session ID. Omit the command and revision. At the next pause, check that the first sample returned 200 and `variables` includes `reader` of type `string`. Step again using the latest revision. At step 3 expect one selector match. Zero matches suggests a stale selector. Multiple matches suggest that the selector needs to be more specific.
4. Call `journey_debug_snapshot` with the latest paused revision after `go`. Use the session ID and revision from status in place of these example values.

   ```json
   {"schemaVersion":"1.0.0","sessionId":"00000000-0000-4000-8000-000000000001","revision":8}
   ```

   Find the `summary` node with `target: true`. The `details` node should have `expanded: false`. Send `step`, poll again, and request a snapshot at the new revision. The section should now be expanded and its paragraph visible. If the correct element is hidden or disabled, check the preceding actions before changing its selector.
5. Send `resume` and poll until the state is `passed` or `failed`. Expect six samples, two variable names and exactly two fixture requests. To reproduce a failure, change the paragraph text in the fixture, restart it and start a fresh debug session. Expect failure at step 6. Stop the fixture with Ctrl+C.

Snapshots list up to 128 body descendants in document order. Depth starts at zero for direct children. A node marks `target` only for the current approved selector. Unrecognized tags appear as `other`. A truncated snapshot can omit the target, so check the full match count in status. Visibility describes layout at the pause and does not guarantee a successful click. The snapshot contains no text, input values, URLs, IDs or class names. It cannot run arbitrary selectors. Each new revision invalidates the previous snapshot.

Use `pause` during continuous execution to stop before the next action. An in-flight action can finish. Use `cancel` to interrupt the run. Refresh status after any stale revision response. Each connection owns one session at a time. Closing the connection or reaching the two-minute deadline releases the browser and temporary results. A new approved run replaces the previous terminal status.

This permission is independent of `--allow-local-run` and `--allow-writes`. Use a disposable fixture you own. Each session accepts one scenario with 1–20 step attempts. Each [HTTP retry](../site/guides/protocols.md#retry-a-busy-http-endpoint) counts toward that limit. Check `maxStepAttempts` before approval. Stepping through a request executes its entire retry policy and pauses before the next step. Literal GET and `go` URLs must use the configured loopback origin with a simple path and no query. GET supports numeric status checks and top-level JSON field extraction. Each response is limited to 1 MiB. Chrome receives static HTML from a single GET per `go`. Scripts, subresources, cookies, form submissions and redirects are disabled. For `click`, `storeText` and `assertText`, use a single tag, class or ID, or list those simple selectors in order under `locators` with `by: css`. The latter accepts literal text or a previously captured variable. The agent sees names, types, selector counts and sample metadata. Bodies, screenshots and variable values stay out of responses. Use the regular CLI for authenticated sites and project tools. For local vision decisions, see [Debug a runtime AI step](#debug-a-runtime-ai-step).

To repeat the installed Codex walkthrough above with browser stepping enabled, append `--browser`. After the repair and transfer checks, Codex creates a second journey and steps through two additional GETs to the repaired path and `/fixture`. It compares snapshots before and after the click, resumes through the assertion and verifies all four samples.

### Step through a JavaScript click handler

Use this opt-in mode with a disposable local app you trust. It runs page JavaScript. Keep the default static mode for untrusted fixtures. A pause stops the journey before the next step. Timers and page code can still run. A snapshot records the page at the pause and stays fixed until you advance.

Start `node examples/api/journey/debug-fixture.mjs` from the checkout root. Give your MCP client the following server arguments, replacing the workspace path with your checkout's example directory.

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-browser-debug", "http://127.0.0.1:8080", "--allow-browser-scripts",
  "--debug-asset", "/profile.js", "--debug-asset", "/user.json"]
```

1. Call `journey_debug_start` with `{"schemaVersion":"1.0.0","path":"debug-interactive.yaml"}`. Review the JavaScript permission, both asset URLs and all steps. Declining sends no traffic.
2. Step through `go`. The fixture should see one GET each for `/profile.js`, `/user.json` and `/interactive.html`. Use `journey_debug_snapshot` with the latest paused revision and check that the button is enabled.
3. Step through the click. The handler reads the cached JSON and disables the button. Check the new snapshot for `disabled: true`, then resume. The final assertion checks the displayed name. Expect three passed samples and no additional fixture requests.
4. To reproduce a missing dependency, remove the `/user.json` argument pair and restart the MCP server. The page cannot fetch the missing data. Expect the assertion to fail. Stop the fixture when finished.

The first approved navigation preloads every listed asset once, including unused assets. Supply up to 16 distinct simple paths ending in `.js`, `.mjs`, `.css` or `.json` on the same origin. Serve each with its matching content type and keep each response within 1 MiB. Redirects fail. A fresh session fetches fresh bytes. Approval covers the paths and script execution, so review what the fixture serves.

Chrome stays offline with an isolated page origin. Page GETs can read the cached assets. The native client sends only the reviewed GETs without page credentials. Scripts cannot use these routes for live API writes, external requests or authenticated sessions. Use the regular CLI for those workflows. For a repeatable Codex check, append `--scripts` to the [repair walkthrough](#exercise-a-repair-through-codex).

### Debug a runtime AI step

Start `node examples/api/journey/debug-fixture.mjs` and a separate local vision model that accepts OpenAI-compatible structured decisions and PNG images at `/v1/chat/completions`. Substitute your model name and port below. Both origins must use HTTP on `127.0.0.1` with distinct explicit ports.

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-browser-debug", "http://127.0.0.1:8080", "--allow-browser-scripts",
  "--allow-browser-ai", "http://127.0.0.1:1234", "vision"]
```

1. Call `journey_ai_debug_start` with `{"schemaVersion":"1.0.0","path":"debug-ai.yaml"}`. Review the [steps](../examples/api/journey/debug-ai.yaml), model and endpoint. The approval includes literal input. Use public fixture data only. The model receives instructions, visible element metadata and screenshots with form fields masked. Other visible content may be sensitive. Check whether your local server forwards data.
2. Send `step` to `journey_ai_debug_control` with the schema version, session ID and current revision. Poll `journey_ai_debug_status` until paused at step 2. Use `journey_debug_snapshot` to inspect the field and button. No inference has run yet.
3. Step again to type the fixture value. Check the first receipt for `typed`. Resume with the latest revision. Expect `clicked`, `read` and `assertion_passed` in the next receipts. The last native assertion compares the paragraph against the saved value. Status shows variable types, decision counts and timings. It omits the screenshots and saved values.
4. Use `cancel` to stop a pending decision. A step can use up to three decisions including waits and scrolls. A session can use up to 30 in two minutes. If you see `RUNTIME_AI_DECISION_LIMIT`, inspect page readiness and the instruction before retrying. Each new run needs approval.

These three AI tools appear only with the model flag. The ordinary debug tools cannot start or control an AI run. Keep the same single-scenario fixture restrictions and set `mode: runtime` on each live step. Only assertions can omit `action`. The model endpoint comes from server startup. The debugger accepts no project tools, provider credentials or compiled alternatives.

## Review a compilation with an agent

Use the local MCP server with a workspace containing the project and the saved bundle. The read-only tool `compilation_compare` takes these arguments.

```json
{"path":"miniperf.yaml","bundle":"known-good.json","scenario":"browse"}
```

It returns the comparison revision, project hashes and counts of scenarios and changed steps. Review the [detailed comparison locally](../site/guides/frozen-replay.md#compare-and-restore-compiled-actions) before granting approval. The agent receives no source or generated action values from this tool.

With `--allow-writes`, pass the same arguments to `compilation_activate` and add `revision` from the comparison and `backup` such as `before-switch.json`. Use a new filename in the workspace root with letters, digits, hyphens or underscores before the extension. The MCP client must confirm the operation. A changed project, stale revision, declined prompt or existing backup prevents replacement. To undo, compare the backup and repeat with a fresh revision and another backup name.

## Check generated YAML offline

Read the JSON from `miniperf project schema` before writing a native project. Use the [offline validator](../site/guides/agent-edits.md#configure-an-offline-yaml-editor) on the parsed document, then run `miniperf plan project.yaml --explain --json` in the workspace. Check the resolved scenario and tool names against the user's request before asking for permission to execute. The schema grants no permission to connect to MCP servers or run project code.
