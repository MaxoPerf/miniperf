# MCP server tools

`miniperf mcp` serves tools to a coding agent, in groups. Files stay inside one workspace, and anything that writes, sends traffic or spends money needs a startup flag and, in most cases, your approval.

## Select tools

Groups are not chosen by name or in YAML. Server flags decide which tools appear:

```sh
miniperf mcp --workspace /absolute/path/to/project --allow-writes
```

By default you get the read and preview tools of the compilation, flows, project and results groups. `--allow-browser-debug` adds the browser group and the browser debugger, `--allow-local-run` the operator group and request debugging, and `--allow-cloud` or `--allow-free-check` the cloud group. Check `tools/list` for the connected session.

`miniperf plugin list --built-in` shows the groups as `miniperf:NAME`. A plugin's tools load with `--plugin PACKAGE` and appear as `plugin.MANIFEST_ID.NAME`. To write one, see [give an MCP client a read-only result tool](../../guides/extending.md#give-an-mcp-client-a-read-only-result-tool).
