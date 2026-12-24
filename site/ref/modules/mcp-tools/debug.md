# debug MCP tools: step through a journey on a local fixture

Lets an agent run an approved journey against a loopback fixture and find the failing step, or pause a Chrome journey step by step. Use it to diagnose a test.

You need an MCP client and MiniPerf installed as `miniperf`. The call below assumes the repository is the workspace and `node examples/api/journey/server.mjs` is running.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": [
        "mcp",
        "--workspace",
        "/absolute/path/to/project",
        "--allow-local-run",
        "http://127.0.0.1:41417"
      ]
    }
  }
}
```

`--allow-browser-debug ORIGIN` adds the step-by-step browser tools. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "journey_debug", "arguments": {"schemaVersion": "1.0.0", "path": "examples/api/journey/retry.yaml"}}
```

After you approve the plan, the reply has `"passed": true` and each request's status and time.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`journey_debug`](../../../../agent-skill/references/tools.md#journey_debug) | Runs literal GET steps and returns timings and the first failure | `--allow-local-run` and your approval |
| [`journey_http_ai_debug`](../../../../agent-skill/references/tools.md#journey_http_ai_debug) | Same, with runtime AI steps judged by a local model | Also `--allow-http-ai` and your approval |
| [`journey_debug_start`](../../../../agent-skill/references/tools.md#journey_debug_start) | Pauses a local Chrome journey before step 1 | `--allow-browser-debug` and your approval |
| [`journey_debug_control`](../../../../agent-skill/references/tools.md#journey_debug_control) | Steps, resumes, pauses or cancels | The session from the start tool |
| [`journey_debug_status`](../../../../agent-skill/references/tools.md#journey_debug_status) | Reads the step, match count, samples and variable names | The session |
| [`journey_debug_snapshot`](../../../../agent-skill/references/tools.md#journey_debug_snapshot) | Lists up to 128 page elements without text or values | A paused session |
| [`journey_ai_debug_start`](../../../../agent-skill/references/tools.md#journey_ai_debug_start) | Starts a browser session with runtime AI steps | Also `--allow-browser-ai` and your approval |
| [`journey_ai_debug_control`](../../../../agent-skill/references/tools.md#journey_ai_debug_control) | Controls that session | The session |
| [`journey_ai_debug_status`](../../../../agent-skill/references/tools.md#journey_ai_debug_status) | Reads that session | The session |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-local-run ORIGIN` | Loopback origin. Off | Enables `journey_debug`. |
| `--allow-http-ai ORIGIN MODEL` | Off | Separate loopback model for `journey_http_ai_debug`. |
| `--allow-browser-debug ORIGIN` | Loopback origin. Off | Enables the browser debugger. |
| `--allow-browser-ai ORIGIN MODEL` | Off | Separate local vision model for the AI debug tools. |
| `--allow-browser-scripts` | Flag. Off | Runs the fixture's JavaScript. Needs `--allow-browser-debug`. |
| `--debug-asset /PATH` | Up to 16 `.js`, `.mjs`, `.css` or `.json` paths | Assets the fixture may load. Needs `--allow-browser-scripts`. |

## Limits and errors

- `journey_debug` takes one scenario and at most ten GET attempts including retries, numeric status checks only, no redirects or cookies.
- The browser debugger takes one scenario and at most 20 steps including retries, one session at a time, and expires after two minutes.
- A model origin must differ from the fixture origin.
- The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Review HTTP retries](../../../../docs/assistants.md#review-http-retries)
- [Example project](../../../../examples/api/journey/retry.yaml)
