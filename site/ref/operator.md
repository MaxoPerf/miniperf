# Inspect results, connect an agent and extend MiniPerf

Use these commands at the terminal. The value after a flag belongs to that flag. Use either one or two dashes on long options. Leave plugin arguments in the spelling required by the plugin.

## Inspect saved results

```sh
miniperf inspect books-results --plain --tier=transaction --filter=passed
```

| Flag | Behavior |
| --- | --- |
| `--plain` | Print an append-only summary without taking over the terminal. |
| `--tier` | Select transaction, step or request. Accepts a separate value or an equals sign. |
| `--filter=VALUE` | Choose all, passed, failed_error_code or failed_assertion. Use an equals sign. |
| `--exclude-failed-transactions` | Select passed. Use only one filter. |
| `--show-evidence` | Include retained exchange details in plain output. Review sensitive content before sharing. |

## Serve MCP over stdio

```sh
miniperf mcp --workspace ./examples/journey
```

Start with read access. Use `tools/list` to discover the actual tools after permissions and plugins are applied. The skill and tool descriptions are available at `miniperf://skill` and `miniperf://tools`.

| Flag | Grant or input |
| --- | --- |
| `--help`, `-h` | Print the invocation and exit. |
| `--workspace DIR` | Select the project root explicitly before allowing runs or cloud access. |
| `--plugin PACKAGE` | Load a trusted installed package. Repeat to add another. |
| `--allow-writes` | Permit workspace changes through write tools. |
| `--allow-evidence-details` | Expose retained exchange details to the client. |
| `--allow-local-run ORIGIN` | Allow execution against the selected local origin. |
| `--allow-http-ai ORIGIN MODEL` | With `--workspace` and `--allow-local-run`, expose `journey_http_ai_debug` for approved GETs and runtime assertions. Use a distinct `http://127.0.0.1:PORT` model origin. MiniPerf appends `/v1/chat/completions`. |
| `--allow-browser-debug ORIGIN` | Enable interactive debugging for one origin. |
| `--allow-browser-ai ORIGIN MODEL` | Set the inference origin and model for browser debugging. |
| `--allow-browser-scripts`, `--debug-asset /PATH` | Authorize page scripts and list each permitted asset path. |
| `--allow-free-check ORIGIN` | Expose `free_runtime_allowance` for one API host. The anonymous GET sends no project and creates no session. |
| `--allow-cloud` | Enable cloud tools for one explicit workspace and destination. |
| `--origin URL`, `--account ID`, `--project ID`, `--name NAME`, `--token-env VARIABLE` | Supply the entire cloud destination. Use the environment variable name for credentials. |
| `--allow-cloud-run DIGEST` | With `--allow-cloud`, offer `cloud_run` for one billable submission. Supply the CLI review digest and approve the load in the client form. |
| `--allow-cloud-cancel` | Also enable cancellation within that destination. |

## Author and diagnose

Use `miniperf assistant author`, `diagnose` or `explain` with the input appropriate to the operation. Check the preview and destination before enabling outbound inference.

| Flags | Meaning |
| --- | --- |
| `--file PATH`, `--content YAML`, `--base-digest SHA256` | Select a project file, proposed content and the expected base when editing. |
| `--results PATH` | Read a workspace KPI file locally. |
| `--include-result-summary` or `--include-result-comparison` | Preview selected metrics or compare selected, all and passed counts and p95. Use only one. Sending still needs approval. |
| `--tier`, `--filter` | Select `transaction` (default), `request` or `step` and `all` (default), `passed`, `failed_assertion` or `failed_error_code`. Aliases are `--sample-kind` and `--outcome`. |
| `--scenario-id`, `--scenario-ref`, `--executor`, `--label`, `--step-label` | Require an exact match for each supplied value. |
| `--from-ms`, `--to-ms` | Start inclusive, end exclusive. Use UTC epoch milliseconds aligned to whole seconds. |
| `--mode local` or `--mode byo`, `--endpoint URL`, `--model NAME` | Choose an inference destination. |
| `--plugin PACKAGE`, `--provider namespace:id` | Use a trusted inference plugin. |
| `--prompt TEXT`, `--context TEXT` | Supply the task and context. |
| `--api-key-env NAME`, `--send`, `--approve-digest SHA256` | Read credentials from the environment and authorize the reviewed provider request. |
| `--apply`, `--confirm` | Confirm a reviewed write where supported. |

Preview a frozen copy with `miniperf assistant freeze --file PATH`. To create it, add `--output DIR --revision SHA256 --apply --confirm`.

For MaxoPerf use `miniperf assistant hosted author` with `--origin`, `--account-id`, `--surface`, `--session-id`, either `--test-id` or `--project-id`, and `--prompt`. For `hosted diagnose` use `--origin` and either `--run-id` or `--share-token-env`. Set `--token-env` to override MAXOPERF_API_KEY. Review before repeating with `--send --approve-digest SHA256`. Use `--help` for current surfaces.

## Plugin commands and SDK

```sh
miniperf sdk scaffold measured-plugin --typescript
miniperf sdk check dist/index.js --valid valid.json --invalid invalid.json
miniperf tool --offline --plugin local-stock-probe stock:fingerprint
```

Run the checks from a built plugin project with its lockfile. Run the final command inside the installed stock example.

| Command | Options |
| --- | --- |
| `sdk scaffold DIR` | Create a new directory. Add `--monitor` for a [queue reader](guide-monitor-extension.html) or omit it for an executor. Combine either with `--typescript` for a typed build. |
| `sdk check ENTRY` | Load trusted JavaScript. Use `--allow-monitor manifest-id:source-id` to check a single monitor, including cancellation and cleanup. Supply `--valid FILE` and `--invalid FILE` for configuration checks, `--capabilities LIST` for comma-separated permissions, `--lock FILE` and `--previous-lock FILE` for dependency checks. |
| `tool` | Use `--offline` to disable downloads. Repeat `--plugin PACKAGE` before the command ID. Everything after the ID and optional `--` separator goes to the tool unchanged. |
