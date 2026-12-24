# project MCP tools: validate, edit and freeze a project

Lets an agent validate and inspect a project, preview a YAML change, and create, compile or freeze files with your approval. This is the group for authoring tests.

You need an MCP client and MiniPerf installed as `miniperf`. Put a `books.yaml` project in the workspace.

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

Add `--allow-writes` to the arguments only when the agent may change files. Then call a tool, shown here as `tools/call` parameters:

```json
{"name": "project_validate", "arguments": {"path": "books.yaml"}}
```

The reply has `"valid": true` and a plan summary, or `false` with diagnostics. No traffic is sent.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`project_validate`](../../../../agent-skill/references/tools.md#project_validate) | Validates a configuration | None |
| [`project_preview`](../../../../agent-skill/references/tools.md#project_preview) | Validates proposed content and shows the change | None |
| [`project_apply`](../../../../agent-skill/references/tools.md#project_apply) | Writes a previewed change | `--allow-writes`, `confirmed: true` and your approval |
| [`project_create`](../../../../agent-skill/references/tools.md#project_create) | Creates one new journey at the workspace root | `--allow-writes` and your approval |
| [`project_manifest`](../../../../agent-skill/references/tools.md#project_manifest) | Returns revision, file size and binding counts | None |
| [`project_compile`](../../../../agent-skill/references/tools.md#project_compile) | Compiles a project and writes its lock | `--allow-writes` and your approval |
| [`project_freeze_preview`](../../../../agent-skill/references/tools.md#project_freeze_preview) | Checks what a frozen copy would contain | None |
| [`project_freeze`](../../../../agent-skill/references/tools.md#project_freeze) | Writes a frozen copy into a new folder | `--allow-writes` and your approval |
| [`project_inspect`](../../../../agent-skill/references/tools.md#project_inspect) | Inspects a frozen load bundle and previews the worker split | None |
| [`inspect_policy`](../../../../agent-skill/references/tools.md#inspect_policy) | Shows each step's mode, AI fallback and heal policy | None |
| [`inspect_heal`](../../../../agent-skill/references/tools.md#inspect_heal) | Lists the heal events of a retained run | None |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-writes` | Flag. Off | Enables the tools that change files. |
| `--allow-local-run ORIGIN --allow-http-ai ORIGIN MODEL` | Off | `project_compile` can call this separate loopback model. It calls no other provider. |

## Limits and errors

- `project_create` takes a new `.yaml` file name in the root, not a lock file, and never overwrites.
- Proposed content and each file are limited to 1 MiB, includes to 128 files and 8 MiB.
- `project_apply` needs the `baseDigest` and `previewId` of a fresh `project_preview`.
- `project_inspect` accepts 1 to 10,000 `workers`, or up to 100 `workerGroups`, not both.
- The diff and approval text redact sensitive lines on a best-effort basis. Read the real content before you approve. The client must support MCP form elicitation for every approval.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Let an agent edit YAML](../../../guides/agent-edits.md)
- [Example project](../../../../examples/api/journey/miniperf.yaml)
