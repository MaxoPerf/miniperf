# results MCP tools: read saved results and failure evidence

Lets an agent summarize saved results, preview an import and look at failed exchanges, all from files in the workspace. Use it to diagnose a finished run without running traffic.

You need an MCP client and MiniPerf installed as `miniperf`. Put a saved JUnit file named `report.xml` in the workspace for the call below.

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
{"name": "results_import_preview", "arguments": {"path": "report.xml", "format": "junit-xml"}}
```

The reply counts events, transactions and outcomes and gives the time range. Nothing is written. Use `miniperf import` to record the results.

## Tools

| Tool | What it does | Needs |
| --- | --- | --- |
| [`results_explain`](../../../../agent-skill/references/tools.md#results_explain) | Summarizes a KPI LDJSON file, or reads AI decision receipts from a `.ai.ldjson` file | None |
| [`results_import_preview`](../../../../agent-skill/references/tools.md#results_import_preview) | Reads one results file with a named reader | None |
| [`results_export_preview`](../../../../agent-skill/references/tools.md#results_export_preview) | Summarizes a journey report for external upload, without uploading | None |
| [`monitor_replay`](../../../../agent-skill/references/tools.md#monitor_replay) | Re-evaluates a saved monitor recording; returns counts and exit code | None |
| [`evidence_list`](../../../../agent-skill/references/tools.md#evidence_list) | Lists failed exchanges without bodies | None |
| [`evidence_detail`](../../../../agent-skill/references/tools.md#evidence_detail) | Shows one failed exchange | Body snippets need `--allow-evidence-details` |

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `--workspace DIR` | Path. Current directory | Root for every file the tools read or write. |
| `--allow-evidence-details` | Flag. Off | Allows `includeBody` in `evidence_detail`. |

## Limits and errors

- `results_explain` and the evidence tools read files of at most 1 MiB: up to 10,000 result rows or 5,000 evidence items. A KPI file must end with a newline.
- `evidence_list` returns the first 100 matches and the total. `stepLabel` needs `sampleKind`.
- A body snippet is at most 2,048 characters of text, redacted on a best-effort basis. It can still hold private data.
- KPI filters do not apply to `.ai.ldjson` files.

## Related

- [Set up the MCP server](../../../../docs/assistants.md)
- [Results reference](ref-results.html)
- [Report readers](ref-modules.html)
