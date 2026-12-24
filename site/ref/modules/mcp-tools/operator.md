# operator MCP tools: run a small local load test with approval

Lets an agent review, start, watch, resize and stop one small test against a loopback target, with your approval for each change. Use it for practice and local checks, not real load.

You need an MCP client and MiniPerf installed as `miniperf`. Local runs work on Linux and macOS. A k6 request plan needs k6 installed outside the workspace. Save this journey as `local.yaml` and serve the target with `node examples/engines/load-lab/server.mjs`:

```yaml
version: 1
execution:
  - {scenario: books, concurrency: 1, initialConcurrency: 1, duration: 5s, arrivalRate: 1}
scenarios:
  books:
    steps:
      - request: {url: "http://127.0.0.1:8787/", status: 200}
```

Then configure the client:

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
        "http://127.0.0.1:8787"
      ]
    }
  }
}
```

The origin is the only target the runs may call. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "run_review", "arguments": {"schemaVersion": "1.0.0", "path": "local.yaml"}}
```

The reply has a `reviewId`, a `planDigest` and the limits. No traffic is sent until you approve `run_start`.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`run_review`](../../../../agent-skill/references/tools.md#run_review) | Checks a plan and returns its limits | The startup flag |
| [`run_start`](../../../../agent-skill/references/tools.md#run_start) | Starts the reviewed plan | Your approval |
| [`run_status`](../../../../agent-skill/references/tools.md#run_status) | Reports progress and the current worker target | None |
| [`run_control`](../../../../agent-skill/references/tools.md#run_control) | Changes the worker limit | Your approval |
| [`run_cancel`](../../../../agent-skill/references/tools.md#run_cancel) | Stops and drains the run | Your approval |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-local-run ORIGIN` | Literal loopback HTTP origin with a port. Off | Registers these tools. It also adds `journey_debug` from the [debug group](ref-mcp-debug.html). |
| `MINIPERF_K6_PATH` | Absolute path. `k6` on `PATH` | k6 for request-list plans. |

## Limits and errors

- A plan file is at most 64 KiB and holds GET requests with literal URLs at the origin, without query strings in journey steps.
- k6 request plans: up to 100 requests, 8 virtual users and 60 seconds.
- Journey plans: one scenario, up to 20 `request`, `go`, `click`, `storeText` or `assertText` steps, 30 seconds, `arrivalRate` up to 100, 8 users (2 with a browser) and 100 requests.
- A review expires after 5 minutes and an approval prompt after 60 seconds. A run accepts 16 concurrency changes.
- The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [MCP tutorial](../../../guides/mcp.md)
- [Example target](../../../../examples/engines/load-lab/server.mjs)
