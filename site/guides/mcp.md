# Author, run, and debug tests from your agent

Give your agent access to a local MiniPerf workspace over Model Context Protocol (MCP). In this walkthrough, the agent creates a test, runs a request that returns 404, previews a repair, and runs it again. You approve each write and each run.

The MCP client starts `miniperf mcp` over standard input and output. You don’t need a MaxoPerf account or an inference key for the server. Each tool’s permission and inputs are in the [tool reference](../../agent-skill/references/tools.md). Your agent may send tool arguments and results to its own model. Use disposable fixtures, review your client permissions, and keep secrets out of prompts and files.

## Connect a workspace

Install Node.js 22.12 or later and the [MiniPerf CLI](https://miniperf.io/library/guide-install.html). On macOS or Linux, unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) into a fresh directory. From the directory containing `examples`, run the following commands. Copy the absolute path that `pwd` prints.

```sh
cd examples/api/journey
pwd
command -v miniperf
node debug-fixture.mjs
```

Leave this terminal running. The fixture listens on `http://127.0.0.1:8080`. Keep that address consistent in the client configuration and test. In another terminal, open the same directory.

Choose one configuration below. Start with read-only access. Replace `/absolute/path/to/examples/api/journey` with the directory you copied. Use the absolute path to the MiniPerf executable if the client doesn’t inherit your shell’s PATH.

### Codex

Add this entry to `~/.codex/config.toml` and start a fresh session. See [Codex MCP configuration](https://developers.openai.com/codex/mcp/).

```toml
[mcp_servers.miniperf]
command = "miniperf"
args = ["mcp", "--workspace", "/absolute/path/to/examples/api/journey"]
```

### Claude Code, Cursor, or Antigravity

For [Claude Code](https://code.claude.com/docs/en/mcp), save this JSON as `mcp.json` and launch `claude --strict-mcp-config --mcp-config ./mcp.json`. For Cursor, merge the server entry into your client’s MCP settings. For [Antigravity CLI](https://antigravity.google/docs/cli/mcp/), merge it into `~/.gemini/config/mcp_config.json`. Preserve existing servers.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": ["mcp", "--workspace", "/absolute/path/to/examples/api/journey"]
    }
  }
}
```

Ask your agent to verify the connection.

> Use only MiniPerf MCP tools. Read miniperf://capabilities and list the available tools. Validate debug.yaml with project_validate. Report any diagnostics. Do not edit files or send requests.

Expect `writesEnabled` and `trafficControl` to be false and the project to validate. If your client doesn’t expose resources, use its tool list and validation result. The server also offers `miniperf://skill` and `miniperf://tools` for operating guidance. The live tool list reflects the startup flags. Some listed tools still enforce permissions at call time.

## Allow writes and one local destination

The rest of the walkthrough requires a client with interactive MCP form elicitation. This lets the server ask for approval. If the client doesn’t display the form, use a client that supports it or keep the session read-only.

Replace the existing `args` array with the following array and reconnect. Keep the same absolute workspace. This grants permission to request writes and local HTTP runs. Browser debugging has a separate flag.

```json
[
  "mcp", "--workspace", "/absolute/path/to/examples/api/journey",
  "--allow-writes", "--allow-local-run", "http://127.0.0.1:8080"
]
```

Check for `writesEnabled: true`, `trafficControl: true`, and the `journey_debug` tool. Tell your agent to use only MiniPerf tools and wait for approval before each change or run. The server’s workspace boundaries apply to MiniPerf calls. Restrict any separate shell and file tools in the client too.

## Create and run a failing test

Give your agent this prompt. The missing endpoint is deliberate.

> Create smoke.yaml with project_create using exactly the YAML below. Validate the saved file, then call journey_compile for an offline preview. Ask me before using journey_debug. Stop after the first failed request and report the step and HTTP status.

```yaml
# part of a file
# Use a missing route to practice failure diagnosis before approving a repair.
scenarios:
  smoke:
    steps:
      - request: {url: "http://127.0.0.1:8080/missing", status: 200}
```

Review the new filename and destination. Declining creation leaves the workspace unchanged. Creation accepts a new journey at the workspace root. If `smoke.yaml` already exists, use a fresh name throughout. Validation and compilation preview produce no traffic.

For clients that show tool calls, these JSON objects are the `tools/call` parameters. Each call is separate. The first passes YAML as a string.

```json
{"name":"project_create","arguments":{"path":"smoke.yaml","content":"scenarios:\n  smoke:\n    steps:\n      - request: {url: \"http://127.0.0.1:8080/missing\", status: 200}\n"}}
```

```json
{"name":"project_validate","arguments":{"path":"smoke.yaml"}}
```

```json
{"name":"journey_compile","arguments":{"path":"smoke.yaml"}}
```

```json
{"name":"journey_debug","arguments":{"schemaVersion":"1.0.0","path":"smoke.yaml"}}
```

Approve one GET to `/missing`. Expect `failedStep: 1` and `samples[0].responseCode` equal to `"404"`. The fixture terminal should log one request. The debugger permits up to ten GET attempts including retries at the approved loopback origin. Redirects, cookies, browser actions, external tools, and inference are outside this HTTP profile.

## Preview a repair and verify the result

The fixture serves a reader at `/user.json`. Ask the agent to repair the URL while keeping the status assertion.

> Use project_preview to change only /missing to /user.json. Show me the diff and validation result. Wait for my confirmation. Apply exactly the reviewed content with project_apply and run journey_debug again with approval. Compare both outcomes.

```json
{"name":"project_preview","arguments":{"path":"smoke.yaml","content":"scenarios:\n  smoke:\n    steps:\n      - request: {url: \"http://127.0.0.1:8080/user.json\", status: 200}\n"}}
```

Check `valid: true`. For `project_apply`, pass the identical `path` and `content`, the returned `baseDigest` and `previewId`, and `confirmed: true` after review. Approve the client form separately. It shows the changed lines exactly as they will be written. The apply is refused, and you edit the file yourself, when the change touches `services`, `modules`, `env`, `includedConfigs`, a credential field, a secret query parameter or a URL with a user name. The same applies to a change that uses YAML aliases or exceeds 16,000 characters. `project_create` follows the same rules and shows the whole new file. Cancelling the call withdraws the approval. A changed file, changed proposal, consumed preview, or new server session requires a fresh preview.

Repeat the same `journey_debug` request. Expect `passed: true` and response code `"200"`. Check that the fixture logged exactly one new GET to `/user.json`.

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
