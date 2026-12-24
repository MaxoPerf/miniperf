# cloud MCP tools: MaxoPerf sync, managed runs and free allowance

Lets an agent compare and transfer a project with one MaxoPerf destination, look up managed runs and, with separate grants, compile, launch or cancel them. It can also check the free runtime AI allowance.

You need an MCP client and MiniPerf. The configuration below enables only the anonymous allowance check and needs no account.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": [
        "mcp",
        "--workspace",
        "/absolute/path/to/project",
        "--allow-free-check",
        "https://app.maxoperf.com"
      ]
    }
  }
}
```

The other cloud tools need `--allow-cloud`, `--workspace`, `--origin`, `--account`, `--project`, `--name` and `--token-env`. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "free_runtime_allowance", "arguments": {"schemaVersion": "1.0.0"}}
```

This sends one GET to that origin and returns the remaining anonymous allowance. It sends no project data and starts no test.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`free_runtime_allowance`](../../../../agent-skill/references/tools.md#free_runtime_allowance) | Checks the anonymous runtime AI allowance | `--allow-free-check` |
| [`cloud_preview`](../../../../agent-skill/references/tools.md#cloud_preview) | Compares or prepares a transfer without writing | `--allow-cloud` |
| [`cloud_status`](../../../../agent-skill/references/tools.md#cloud_status) | Looks up a managed run | `--allow-cloud` |
| [`cloud_compile_status`](../../../../agent-skill/references/tools.md#cloud_compile_status) | Looks up a managed compilation | `--allow-cloud` |
| [`cloud_sources`](../../../../agent-skill/references/tools.md#cloud_sources) | Lists uploaded source revisions | `--allow-cloud` |
| [`cloud_review`](../../../../agent-skill/references/tools.md#cloud_review) | Summarizes a saved managed test | `--allow-cloud` |
| [`cloud_apply`](../../../../agent-skill/references/tools.md#cloud_apply) | Performs the last previewed transfer | `--allow-writes` and your approval |
| [`cloud_compile`](../../../../agent-skill/references/tools.md#cloud_compile) | Previews or runs metered AI generation | `--allow-writes` and your approval to apply |
| [`cloud_run`](../../../../agent-skill/references/tools.md#cloud_run) | Launches one billable run | `--allow-cloud-run DIGEST` and your approval |
| [`cloud_cancel`](../../../../agent-skill/references/tools.md#cloud_cancel) | Cancels a managed run | `--allow-cloud-cancel` and your approval |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-free-check ORIGIN` | HTTPS or loopback HTTP origin. Off | Enables the allowance check. |
| `--allow-cloud` | Flag. Off | Enables cloud tools for one destination. |
| `--origin`, `--account`, `--project`, `--name` | Required with `--allow-cloud` | The fixed destination. |
| `--token-env VARIABLE` | Required with `--allow-cloud` | Variable that holds the token. |
| `--allow-writes` | Flag. Off | Enables the tools that change files. |
| `--allow-cloud-run DIGEST` | 64 hex characters. Off | Approves one launch matching a CLI preview. |
| `--allow-cloud-cancel` | Flag. Off | Enables cancellation. |

## Limits and errors

- `cloud_apply` uses the latest preview once, within 5 minutes, and only while the project is unchanged.
- One cloud operation runs at a time. `cloud_run` submits at most once per server session.
- After an unconfirmed launch, generation or cancel, check the matching status tool with the same key. Do not send a new key.
- A pushed project includes its complete source. Check it for secrets before you approve. The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Launch a managed run](../../../guides/launch.md)
- [Free runtime AI](../../../guides/free-runtime.md)
