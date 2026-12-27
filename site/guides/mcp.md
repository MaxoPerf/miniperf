# Tutorial: test with your coding agent

Give your agent access to a local MiniPerf workspace over Model Context Protocol (MCP). In this walkthrough, the agent creates a test, runs a request that returns 404, previews a repair, and runs it again. You approve each write and each run.

The MCP client starts `miniperf mcp` over standard input and output. You don’t need a MaxoPerf account or an inference key for the server. Each tool’s permission and inputs are in the [tool reference](../../agent-skill/references/tools.md). Your agent may send tool arguments and results to its own model. Use disposable fixtures, review your client permissions, and keep secrets out of prompts and files.

## Connect a workspace

Install Node.js 22.16 or later (not 23) and the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html). On macOS or Linux, unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) into a fresh directory. From the directory containing `examples`, run the following commands. Copy the absolute path that `pwd` prints.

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

### Give your agent a bounded task

Download the [agent skill](https://miniperf.io/assets/miniperf-skill.zip) to teach your agent the MiniPerf workflow. Start with a task that changes nothing.

```text
Validate miniperf.yaml with project_validate. Explain the planned browser and API steps. Show the proposed changes before editing. Do not start a run or upload anything.
```

Never put tokens in a project file.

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
