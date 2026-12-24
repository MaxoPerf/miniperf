# compilation MCP tools: preview and switch compiled actions

Lets an agent preview a journey compilation offline, compare a saved compilation with the project and, with approval, activate it. Use it to review compiled actions without calling a model.

You need an MCP client and MiniPerf installed as `miniperf`.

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

These tools need no permission flag. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "journey_compile", "arguments": {"path": "books.yaml"}}
```

For a project whose steps are all explicit, the reply has `"preview": true` and the scenario counts. Nothing is written or run.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`journey_compile`](../../../../agent-skill/references/tools.md#journey_compile) | Previews compilation offline, or expands HTTP flows for `k6`, `jmeter`, `locust` or `gatling` | None |
| [`compilation_compare`](../../../../agent-skill/references/tools.md#compilation_compare) | Compares a saved compilation with the current project; returns hashes and counts | None |
| [`compilation_activate`](../../../../agent-skill/references/tools.md#compilation_activate) | Backs up the project and replaces its lock with the reviewed actions | `--allow-writes` and your approval |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-writes` | Flag. Off | Enables the tools that change files. |

## Limits and errors

- `journey_compile` cannot compile English. A step that is not compiled yet returns an error.
- `compilation_compare` takes a `.yaml` project and a `.json` bundle inside the workspace.
- `compilation_activate` needs the 64-character `revision` from the comparison and a new `backup` file name ending in `.json`. A changed project or an existing backup stops it.
- The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Compare and restore compiled actions](../../../guides/frozen-replay.md#compare-and-restore-compiled-actions)
- [Example project](../../../../examples/api/journey/miniperf.yaml)
