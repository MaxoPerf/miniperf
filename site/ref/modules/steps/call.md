# call step: run a project tool

The `call` step runs one method of a tool that the project declares, such as a module, command, HTTP endpoint or MCP server. Use it for work that a request cannot do.

The example needs [catalog.mjs](../../../../examples/api/journey/catalog.mjs): save the file as `call.yaml` in `examples/api/journey`.

```yaml
version: 1
tools:
  catalog:
    module: ./catalog.mjs
    functions: {link: {}}
scenarios:
  links:
    steps:
      - call: catalog.link
        with: {origin: 'https://example.test', id: 17}
        save: detail
      - assert: 'detail == "https://example.test/books/17"'
```

Run `miniperf run call.yaml --trust-tools`. The assertion passes. Without `--trust-tools` the run stops before the tool loads. The flag lets the code run with your permissions, so review it first.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `call` | `namespace.method`, required | A method of an entry under `tools`. |
| `with` | map, `{}` | Arguments. |
| `save` | name | Stores the result. |
| `sensitive` | boolean, `false` | Masks the saved result. Needs `save`. |

`id`, `label` and `hooks` also go beside `call`. A tool has one source: `module`, `package`, `command`, `python`, `http` or `mcp`. It can set `timeoutMs` (default 60000). When `functions` is present, only those methods are available.

## Limits and errors

- A cancelled call can have applied its effect. The step reports an uncertain outcome.
- Coordinated multi-worker runs cannot use project tools.
- `call` does not run a flow. Use `use:` for [flows](../../../guides/flows.md).

## Related

- [Tool declarations and calls](ref-journey.html#tool-declarations-and-calls)
- [Project tools guide](../../../guides/project-tools.md)
