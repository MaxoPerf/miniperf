# Debug a test from your agent
<!-- navigation {"group":"agents"} -->

Use the local MCP server to step through a browser journey, inspect a failed request and ask a model about one response. [Connect a workspace](mcp.md#connect-a-workspace) first.

## Step through the browser

Install Google Chrome. For this read-only debugging session, replace the server arguments and reconnect.

```json
[
  "mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-browser-debug", "http://127.0.0.1:8080"
]
```

Ask your agent to use the included `debug.yaml` fixture.

> Start journey_debug_start for debug.yaml. Step once to fetch the reader and once to load the profile. At each pause show me the step number, selector match count, and variable names and types. Use journey_debug_snapshot before and after the click. Then resume and report the final assertions.

```json
{"name":"journey_debug_start","arguments":{"schemaVersion":"1.0.0","path":"debug.yaml"}}
```

After approval the session pauses before step 1. Keep the returned `sessionId`. Every call below includes `schemaVersion: "1.0.0"` and that session ID.

| Tool | Additional fields | What to check |
| --- | --- | --- |
| `journey_debug_control` | Latest `revision`, `command: "step"` | Dispatch one step, then poll status. |
| `journey_debug_status` | None | Wait for `paused` or a terminal state. Use the new revision for the next command. |
| `journey_debug_snapshot` | Latest paused `revision` after navigation | Check visibility, selector matches, and whether the details element expanded. |
| `journey_debug_control` | Latest `revision`, `command: "resume"` or `"cancel"` | Continue to completion or stop, then poll status. |

The first GET extracts `reader`. The click expands the profile. Two compiled assertions check the heading and displayed name. Snapshots omit text and values. The session expires after two minutes. Start a new approved session if it expires. This profile handles static pages with scripts disabled. Live AI requires a separate evaluator grant.

## Ask a model about an HTTP response

Keep the fixture running. Save this file as `reader.yaml` in the workspace. The status check runs before the model sees the question.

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

Use a local model that supports structured responses at `/v1/chat/completions`. Replace the port and model name below with your evaluator’s settings. The fixture and evaluator must use separate HTTP ports on `127.0.0.1`. Reconnect with these server arguments.

```json
[
  "mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-local-run", "http://127.0.0.1:8080",
  "--allow-http-ai", "http://127.0.0.1:1234", "local-model"
]
```

> Use journey_http_ai_debug once on reader.yaml. Show me the GET, question, evaluator and evidence policy for approval. Report the verdict and counts. Stop if the tool is unavailable or the run fails.

```json
{"name":"journey_http_ai_debug","arguments":{"schemaVersion":"1.0.0","path":"reader.yaml"}}
```

Check for `httpAiDebug: true` in `miniperf://capabilities`. The form should show one GET to `/user.json` and one decision. Approve only public fixture data. The local evaluator receives the question, status and masked response body. Check whether it forwards data.

A successful check returns `passed: true`, `requests: 1`, `decisions: 1` and `failedAssertions: 0`. Change the expected status to 201 and approve another call to verify that an unexpected status stops the run before inference.

Use one `http` execution with 1–10 literal GETs and 1–10 runtime assertions directly following their requests. Use JSON or plain text responses up to 32 KiB. Leave out query strings, headers, variables, cookies, retries and redirects. This tool returns a summary in one call. The ordinary `journey_debug` tool runs without AI.

Restore `status: 200` before testing a local load engine. Add `driver: k6` beside `executor: http` in `reader.yaml`. You can also use `jmeter`, `locust` or `gatling`. Install the selected engine where the MCP server runs. Repeat the tool call and verify that the approval names the engine and asks to launch generated code. The debugger isolates cookies on every GET, including consecutive requests to the same host. A change to the driver after approval stops the call. Inspect the new plan before approving again.

## Step through a mixed journey

The local debugger allows 15 seconds for Chrome startup and five seconds for each browser action. A session expires after two minutes.

Start a fixture from the package root with `node examples/api/journey/debug-fixture.mjs`. Install Google Chrome and launch a fresh stdio server from your MCP client. Set the workspace to the absolute path of the directory containing the [fixture server](../../examples/api/journey/debug-fixture.mjs).

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey", "--allow-browser-debug", "http://127.0.0.1:8080"]
```

Open [debug.yaml](../../examples/api/journey/debug.yaml). The API returns a reader name. A click reveals the profile, then the test stores the displayed name and compares it with the API result. The browser stays open between steps.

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

This permission is independent of `--allow-local-run` and `--allow-writes`. Use a disposable fixture you own. Each session accepts one scenario with 1–20 step attempts. Each [HTTP retry](protocols.md#retry-a-busy-http-endpoint) counts toward that limit. Check `maxStepAttempts` before approval. Stepping through a request executes its entire retry policy and pauses before the next step. Literal GET and `go` URLs must use the configured loopback origin with a simple path and no query. GET supports numeric status checks and top-level JSON field extraction. Each response is limited to 1 MiB. Chrome receives static HTML from a single GET per `go`. Scripts, subresources, cookies, form submissions and redirects are disabled. For `click`, `storeText` and `assertText`, use a single tag, class or ID, or list those simple selectors in order under `locators` with `by: css`. The latter accepts literal text or a previously captured variable. The agent sees names, types, selector counts and sample metadata. Bodies, screenshots and variable values stay out of responses. Use the regular CLI for authenticated sites and project tools. For local vision decisions, see [Debug a runtime AI step](#debug-a-runtime-ai-step).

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

Chrome stays offline with an isolated page origin. Page GETs can read the cached assets. The native client sends only the reviewed GETs without page credentials. Scripts cannot use these routes for live API writes, external requests or authenticated sessions. Use the regular CLI for those workflows. For a repeatable Codex check, append `--scripts` to the [repair walkthrough](../../docs/contributor-testing.md#exercise-a-repair-through-codex).

### Debug a runtime AI step

Start `node examples/api/journey/debug-fixture.mjs` and a separate local vision model that accepts OpenAI-compatible structured decisions and PNG images at `/v1/chat/completions`. Substitute your model name and port below. Both origins must use HTTP on `127.0.0.1` with distinct explicit ports.

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-browser-debug", "http://127.0.0.1:8080", "--allow-browser-scripts",
  "--allow-browser-ai", "http://127.0.0.1:1234", "vision"]
```

1. Call `journey_ai_debug_start` with `{"schemaVersion":"1.0.0","path":"debug-ai.yaml"}`. Review the [steps](../../examples/api/journey/debug-ai.yaml), model and endpoint. The approval includes literal input. Use public fixture data only. The model receives instructions, visible element metadata and screenshots with form fields masked. Other visible content may be sensitive. Check whether your local server forwards data.
2. Send `step` to `journey_ai_debug_control` with the schema version, session ID and current revision. Poll `journey_ai_debug_status` until paused at step 2. Use `journey_debug_snapshot` to inspect the field and button. No inference has run yet.
3. Step again to type the fixture value. Check the first receipt for `typed`. Resume with the latest revision. Expect `clicked`, `read` and `assertion_passed` in the next receipts. The last native assertion compares the paragraph against the saved value. Status shows variable types, decision counts and timings. It omits the screenshots and saved values.
4. Use `cancel` to stop a pending decision. A step can use up to three decisions including waits and scrolls. A session can use up to 30 in two minutes. If you see `RUNTIME_AI_DECISION_LIMIT`, inspect page readiness and the instruction before retrying. Each new run needs approval.

These three AI tools appear only with the model flag. The ordinary debug tools cannot start or control an AI run. Keep the same single-scenario fixture restrictions and set `mode: runtime` on each live step. Only assertions can omit `action`. The model endpoint comes from server startup. The debugger accepts no project tools, provider credentials or compiled alternatives.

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

Body text stays hidden unless the operator started the server with `--allow-evidence-details` and approved a request with `includeBody` set to true. Treat even a redacted snippet as private. See [saved results](../../docs/results.md) for the corresponding CLI workflow.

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
