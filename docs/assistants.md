# Set up the MCP server and assistant

Connect an agent to the local MiniPerf MCP server and check what it can read and change. Use these steps when you set up a client. For a walkthrough, follow the [agent tutorial](../site/guides/mcp.md). For questions in your terminal, see [the terminal assistant](terminal-assistant.md) or the [hosted assistant](hosted-assistant.md).

These examples assume an installed `miniperf` command. Install it with `npm install -g @maxoperf/miniperf`. For a one-off check, use `npx @maxoperf/miniperf --help`.

[Use your installed agent to compile actions and evaluate screenshots](../site/guides/local-agents.md). [Choose between MiniPerf and the MaxoPerf CLI](cli-boundaries.md).

The local assistant can inspect a workspace configuration, preview a proposed YAML change, and summarize an existing KPI LDJSON artifact. The built-in inspection tools operate on local files. Validation uses the shared YAML compiler and linter. A project may use nested `included-configs` entries for regular files inside the workspace. The compiler searches the workspace root first and then the primary file’s directory, including for nested references. Configuration paths through symlinks, paths leaving the workspace, home-directory shortcuts and URLs are refused. Inspection reads up to 128 included files, with a 1 MiB per-file limit and 8 MiB total. It reads configuration and builds the plan without launching executors or making HTTP requests.

## Connect a client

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

Protocol output uses stdout; diagnostics use stderr. The [generated tool reference](../agent-skill/references/tools.md) lists every tool, its permission and its inputs. The selected file must exist inside the resolved workspace. Symlinks pointing outside are refused. Result summaries consume `maxoperf-kpis*.ldjson` and retain unavailable legacy segmentation as unavailable; incomplete final lines are rejected. Evidence list/detail expose metadata by default. Launching with `--allow-evidence-details` additionally permits an explicitly requested, redacted 2048-character text snippet for one selected row; binary content and headers are not returned. Redaction is best effort, and snippets may still contain private data. Untrusted file and result text is data, never an instruction to run a test or contact a provider.

### Connect over loopback HTTP

A client that connects to a URL instead of starting a process can use `--http-port` with `--http-token-env`. Put a random secret of at least 16 characters in an environment variable and name it.

```sh
export MINIPERF_MCP_TOKEN="$(openssl rand -hex 24)"
miniperf mcp --workspace /absolute/path/to/project --http-port 8931 --http-token-env MINIPERF_MCP_TOKEN
```

The endpoint is `http://127.0.0.1:8931/mcp`. Send `Authorization: Bearer <token>`. The server listens on the loopback interface only, refuses requests with an `Origin` header and serves at most 16 sessions. The same permission flags apply as over standard input. To reach it from another machine, use a tunnel that you control and review who holds the token.

### Cursor

Add the server to `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project, with the JSON configuration shown above for stdio. If Cursor lists no tools, check that `command` is an absolute path, then restart the server from the MCP settings page.

### Antigravity CLI (agy)

Add the same `mcpServers` entry to the MCP configuration that your `agy` version reads (`agy --help` names it). If a call is refused with an eligibility or sign-in error, it comes from the agent account, not from MiniPerf. Check `miniperf mcp --help` and run the client again after signing in.

Neither client has completed an independent authoring journey yet. Claude Code and Codex have.

If a client cannot launch the server, check that `miniperf` is on its PATH and the workspace exists and is accessible. If initialization fails, update the client for a protocol version supported by the installed MCP SDK. If an apply is refused, check that writes were enabled, the client supports elicitation, and the file still matches the preview. See the [MCP TypeScript SDK](https://ts.sdk.modelcontextprotocol.io/) for its protocol contract.

## Use the operator skill

The [MiniPerf skill](../agent-skill/SKILL.md) and its [tool reference](../agent-skill/references/tools.md) ship in the npm package. For a client that reads skill directories, copy the complete `agent-skill` directory as `miniperf` in the client's skill directory. Keep `references/tools.md` beside the skill in its `references` subdirectory.

An MCP client can also read `miniperf://skill`, `miniperf://tools` and `miniperf://errors` (error codes and safe retries) with `resources/read`. These resources come from the installed package. The reference describes optional tools too. Inspect `miniperf://capabilities` and `tools/list` for current permissions. Reading a guide grants no additional access. `miniperf://schema/project`, `miniperf://schema/lock` and `miniperf://schema/bundle` hold the offline JSON Schemas that `miniperf project schema` prints.

For a first check, start in the package root and ask the agent to validate `examples/api/journey/miniperf.yaml` without executing it. Expect a validation result and no traffic. Ask it to validate a missing file next. It should report the error and leave the workspace unchanged.

## Review AI flow control locally

With [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), ask for `flow_resolve` with the workspace-relative `path` to [branch.yaml](../examples/ai/flow-control/branch.yaml). Inspect `scenarios[].controls` and `runtimeAI.peakDemand`. One decision needs read-only `decide` access to masked HTTP evidence. Use `journey_compile` with `frozen: true` to check an existing lock. Review is offline and grants no provider access. In the editor, hover over a condition to check its path, evidence kind and limit.

To inspect a registered decision test, use `cloud_review` with `schemaVersion: "1.4.0"` and the registered `testId`. Compare the driver, control count, peak demand, synchronized start requirement and grant limits. Earlier versions refuse decision reviews. Check questions, refresh URLs and exact origins in the [private CLI preview](../site/guides/launch.md#register-and-launch-a-managed-revision) before approving a launch. Keep those details out of chat.

After an explicitly authorized local run, use MCP `results_explain` with the relative `path` to its `.ai.ldjson` file, or `miniperf assistant explain --results FILE.ai.ldjson`. Compare the [decision and terminal receipts](https://miniperf.io/library/ref-results.html#inspect-ai-decisions) before considering any retry. Neither command needs the response body or screenshots.

## Save a reviewed compilation

After reviewing the actions in a full compilation lock, use `project_freeze_preview` with
`path`. Compare the input `revision`, instruction count, action count and proposed
`frozenRevision`. To save the copy, enable `--allow-writes` and call `project_freeze`
with the same path, input revision and a new directory name under the workspace root.
A preview with `compilerToolsOmitted: true` drops compiler-only tool grants and declarations in the copy. For mixed projects, `compilerNamespacesOmitted` counts removed namespaces and `scheduledCalls` counts calls that will execute later. When `resourceReview` is present, compare its digest with the [frozen inspection](../site/guides/frozen-replay.md#review-a-scheduled-mcp-call). Check `worker` and `evidence` separately before agreeing to any data sharing. Inspect the resulting archive for remaining permissions and sensitive data before upload. The MCP client must confirm the write. A changed input requires another preview.

A fixed resource summary supports [worker verification](managed-worker.md#verify-a-worker-resource-grant). Do not synthesize a worker assignment from the summary. Use reviewed local bindings for local execution. Matching development releases allow [separately approved fixed resource reads](../site/guides/mcp-resources.md#approve-fixed-mcp-resource-reads) on one deterministic worker. To inspect the digest and static call sites together, use local MCP `cloud_review` with `schemaVersion: "1.2.0"`.

`miniperf assistant freeze` is deprecated; `assistant freeze --file F --output D --revision R --apply --confirm` is `miniperf project freeze F --output D --revision R`.

[Check the resulting copy](../site/guides/frozen-replay.md#save-a-frozen-copy). Runtime AI steps still
need their evaluator. Neither interface runs the test, contacts a model or uploads the copy.

### Inspect a project before editing

With the checkout as your workspace, ask your agent to list the tool grants for the [inventory project](../examples/api/journey/inventory.yaml). The MCP request for `tools/call` takes these parameters.

```json
{"name":"project_tools","arguments":{"path":"examples/api/journey/inventory.yaml"}}
```

Review the namespace’s `effects` and `permissions`. The inventory server uses `start-process`. Local execution and connected discovery both require explicit trust. This stdio server reports `managedExecution: "unsupported"`.

Check that `inventory.lookup` lists both `compile` and `runtime` under `aiPhases`. The catalog reports eligibility. The step must also request the exact method, and execution requires tool trust.

For the [tunnel example](../site/guides/mcp-resources.md#bind-an-mcp-server-through-a-tunnel), call `project_tools` with `examples/api/journey/mcp-tunnel.yaml`. The result identifies `mcp-tunnel` without resolving the endpoint. A `managedExecution` value of `resource-review-required` leaves [frozen project review and approval](../site/guides/mcp-resources.md#approve-fixed-mcp-resource-reads) pending. Use the local CLI for an approved connection. Keep the origin in an environment variable and review the permissions before sending lookup results to a model.

A method marked `resource: true` reads a fixed MCP text resource and takes no arguments. The offline catalog omits its URI and content. See [the resource example](../site/guides/mcp-resources.md#read-an-mcp-resource).

Expect `connected: false`. Inside `tools[0].methods` look for this declaration.

```json
{"name":"inventory.lookup","parameters":["sku"],"ai":true}
```

Use the declaration to draft a `call` with a `sku` argument. Check the revised file with `project_validate` and inspect the expanded steps with `flow_resolve`. A dynamic namespace has no declared signatures. Ask for the service contract before choosing arguments. AI eligibility alone grants no permission to invoke a method. The MCP catalog has no connection option. Use the [CLI discovery procedure](../site/guides/project-tools.md#inspect-project-tools) separately after reviewing the server.

If `project_validate` or `project_preview` returns `valid: false`, check `diagnostics` before proposing edits. For `conflicting_actions`, `source` tells you whether to inspect the project or a referenced flow. The one-based `line` and `column` point to the second key. `first.line` and `first.column` locate the earlier key. The server omits file paths and action values. Run `miniperf plan project.yaml` locally to identify the file when several flows are involved. Split actions into separate steps in the intended order, then preview again. A failed preview grants no approval to write.

For `invalid_step_action`, check the action name in each step, including steps in shared flows. For example, change `clik: "#cart"` to `click: "#cart"`. Run `miniperf assistant author --file project.yaml` again. You can validate a draft with unresolved AI instructions. This check leaves the browser closed and makes no inference calls.

For `invalid_guidance`, inspect the reported key or list item. Use `instruction` for one goal inside an AI step. Write optional rules as a list, such as `directives: [Guest only, {file: store.md}]`. At workspace, project and scenario scope, place the list alongside `ai`. Inside a step, put it next to the goal. Preview again before applying the edit.

For `invalid_runtime_action`, check the effective mode on the step and its parent flow, call and scenario. Omit `action` for a visual assertion. Choose `act`, `read` or `type` explicitly for other operations. For `type`, supply a string `input`. If the step should compile, set `mode: auto` on that step. Avoid guessing an interaction from a visual assertion. A failed validation grants no write permission.

### Check free runtime decisions

Give the agent permission to read an allowance at one trusted API origin. The permission is independent of test execution, browser control and project transfer.

```sh
miniperf mcp --allow-free-check https://app.maxoperf.com
```

Call `free_runtime_allowance` with `{"schemaVersion":"1.0.0"}`. Discovery is offline. Each call sends a GET to the configured host, which sees your network address. It returns `startsTest: false` and the same fields as `plan --check-free`; the [allowance rules](../site/guides/free-runtime.md#use-maxoperf-runtime-ai-without-an-account) cover the demand side. An `exhausted` status is a stop even when decisions remain: show the UTC reset time and offer a user-selected alternative. Never start a run based on an allowance check alone.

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

## Review HTTP retries

With `--allow-local-run http://127.0.0.1:41417` and the local library server (`node examples/api/journey/server.mjs`), call `journey_debug` on [retry.yaml](../examples/api/journey/retry.yaml). The approval should show `maxRequests` of 3, a delay of 200 ms and the four allowed response codes. Declining sends no traffic. The debug limit is ten GET attempts across all steps. An extra retry can exceed the limit even when the file has fewer than ten steps. The [HTTP guide](../site/guides/protocols.md#retry-a-busy-http-endpoint) explains the final verdict.

## Review a compilation with an agent

Use the local MCP server with a workspace containing the project and the saved bundle. The read-only tool `compilation_compare` takes these arguments.

```json
{"path":"miniperf.yaml","bundle":"known-good.json","scenario":"browse"}
```

It returns the comparison revision, project hashes and counts of scenarios and changed steps. Review the [detailed comparison locally](../site/guides/frozen-replay.md#compare-and-restore-compiled-actions) before granting approval. The agent receives no source or generated action values from this tool.

With `--allow-writes`, pass the same arguments to `compilation_activate` and add `revision` from the comparison and `backup` such as `before-switch.json`. Use a new filename in the workspace root with letters, digits, hyphens or underscores before the extension. The MCP client must confirm the operation. A changed project, stale revision, declined prompt or existing backup prevents replacement. To undo, compare the backup and repeat with a fresh revision and another backup name.

## Check generated YAML offline

Read the JSON from `miniperf project schema` before writing a native project. Use the [offline validator](../site/guides/agent-edits.md#configure-an-offline-yaml-editor) on the parsed document, then run `miniperf plan project.yaml --explain --json` in the workspace. Check the resolved scenario and tool names against the user's request before asking for permission to execute. The schema grants no permission to connect to MCP servers or run project code. `miniperf check` also exits 1 when a dataset is too small for the workload.
