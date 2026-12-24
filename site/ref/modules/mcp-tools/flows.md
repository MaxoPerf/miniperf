# flows MCP tools: inspect, pin and rewrite journey flows

Lets an agent inspect expanded AI steps and declared tools, compare flow dependencies and apply reviewed flow edits. Use it to understand a journey before you change it.

You need an MCP client and MiniPerf installed as `miniperf`. The call below assumes the repository is the workspace.

```json
{
  "mcpServers": {
    "miniperf": {
      "command": "miniperf",
      "args": [
        "mcp",
        "--workspace",
        "/absolute/path/to/project"
      ]
    }
  }
}
```

The read-only tools need no permission flag. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "flow_resolve", "arguments": {"path": "examples/ai/flow-control/branch.yaml"}}
```

The reply shows each scenario, its controls and the peak number of runtime AI decisions. Nothing runs.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`flow_resolve`](../../../../agent-skill/references/tools.md#flow_resolve) | Expands AI steps and flows; reports modes and decision estimates without prompt text | None |
| [`project_tools`](../../../../agent-skill/references/tools.md#project_tools) | Lists declared tools, MCP resource aliases and their effects without connecting | None |
| [`flow_compare`](../../../../agent-skill/references/tools.md#flow_compare) | Previews one scenario against upstream or snapshot flow, instruction and page map files | None |
| [`flow_suggest`](../../../../agent-skill/references/tools.md#flow_suggest) | Suggests existing flows that match the steps, or previews detaching a call | None |
| [`flow_pin`](../../../../agent-skill/references/tools.md#flow_pin) | Saves a reviewed snapshot and pins the scenario to it | `--allow-writes` and your approval |
| [`flow_rewrite`](../../../../agent-skill/references/tools.md#flow_rewrite) | Applies one suggestion or detach | `--allow-writes` and your approval |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-writes` | Flag. Off | Enables the tools that change files. |

## Limits and errors

- `flow_pin` and `flow_rewrite` need the 64-character `revision` from the preview. They do not compile or run.
- `only` and `restore` are mutually exclusive in `flow_compare` and `flow_pin`.
- A `flow_resolve` reply over 1 MiB is refused. Select one scenario.
- The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Flows](ref-journey.html)
- [Example project](../../../../examples/ai/flow-control/branch.yaml)
