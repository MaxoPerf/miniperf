# Reuse a flow and trace its AI directives

A shared reservation can use the same click and status check in several scenarios. Each caller can add context, choose a mode and pin a reviewed version. Start with one call, then follow a value through two nested API flows.

Use Node.js 22.12 or later, Chrome and the MiniPerf preview CLI. Keep the unpacked examples together. From the directory containing `examples`, start the [library server](../../examples/journey/server.mjs) in one terminal and run the other commands in a second terminal.

```sh
node examples/journey/server.mjs
```

## Follow the call into the flow

The [reader project](../../examples/journey/guidance.yaml) opens the book page and gives the reservation call the ID `first`.

```yaml
# The workspace sets general rules. The call adds task-specific guidance.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

Open [reserve.yaml](../../examples/journey/reserve.yaml). Its `submit` step clicks the reserve button. An ordinary text assertion then requires **Reserved**. An AI directive can guide a model, but the explicit assertion enforces the result even when MiniPerf resolves the click locally.

```sh
miniperf plan examples/journey/guidance.yaml --explain
miniperf plan examples/journey/guidance.yaml --explain --show-guidance
```

Use the second command only in a trusted terminal. It prints the actual text. The plan reports `steps[1] · compiled (call)` and points to `reserve.yaml` at `steps[0]`. The call’s mode overrides the workspace default. The directives accumulate in this order.

| Scope | What the click inherits |
| --- | --- |
| Workspace | [style.md](../../examples/journey/style.md) asks for labeled controls and unchanged settings |
| Project | Use English |
| Scenario | Use the catalog |
| Flow | Check status |
| Call | Reserve one copy |

Each nested flow adds its guidance before the corresponding call’s guidance. Step directives come next, then directives inside the AI object. The most specific explicit mode wins. Put shared directives alongside `ai` at workspace, project or scenario scope. A file path is relative to the YAML file that declares it.

Try a temporary rule by adding `--directive "Ignore recommendations"` to the second plan command. It goes last. To use it during execution, supply the same option to both compile and frozen replay. Keep secrets out of shared guidance, prompts and command history.

## Compile and replay one caller

```sh
miniperf compile examples/journey/guidance.yaml --preview --step first.submit
miniperf compile examples/journey/guidance.yaml
miniperf run examples/journey/guidance.yaml --frozen --json
```

The expanded ID combines the call and step IDs. The full scenario has three steps, including the final assertion. Expect one completed iteration with zero failures. A local agent can inspect the same call chain using the MCP tool `flow_resolve` with `path` set to `examples/journey/guidance.yaml` and `scenario` set to `reader`. The tool omits instruction and directive text.

## Bind parameters at the call

The [named flow example](../../examples/journey/named.yaml) resolves the file `flows/Read with identity.yaml` relative to the project. Its two required parameters have different types.

```yaml
# Pass the title as a literal and the password as a secret reference.
- ai: Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER
```

The quoted title contains a comma. The unquoted secret reference keeps the value outside the YAML. Check the packed manifest for `READER`, then use a dummy value with the local server.

```sh
miniperf compile examples/journey/named.yaml
miniperf project pack examples/journey/named.yaml --json
READER=demo-reader miniperf run examples/journey/named.yaml --frozen --secret READER --json
```

## Return values through nested flows

The [catalog scenario](../../examples/journey/outputs.yaml) calls [find-book.yaml](../../examples/journey/flows/find-book.yaml), which calls [catalog-entry.yaml](../../examples/journey/flows/catalog-entry.yaml). The inner request extracts `id` from JSON and `format` from the Content-Type header. The outer flow saves them as `book` and `media`. The scenario gives those outputs local names.

```yaml
# Rename the outputs, then reuse the ID and media type in a request.
- use: ./flows/find-book.yaml
  save: {book: selected, media: responseType}
- request:
    url: ${config.origin}/books/${selected}
    headers:
      X-Catalog-Format: ${responseType}
    status: 200
    assert: {contains: Available}
```

```sh
miniperf compile examples/journey/outputs.yaml
miniperf run examples/journey/outputs.yaml --frozen --plain
```

Expect three successful requests in one iteration. The last request goes to `/books/17` with `X-Catalog-Format: application/json`. When a value is missing, trace the extraction name, each flow’s `outputs` list and the caller’s `save` mapping in order. Stop the server with Ctrl+C.

## Pin the reviewed files

A snapshot preserves the shared source files a scenario uses. A lock records the compiled actions. Pinning changes the project, so try this on a working copy. Review the proposed contents of `reserve.yaml` and `style.md` before applying.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --show-source
```

Replace `REVISION` with the preview’s `revision` value. The separate `snapshot` field identifies the stored files.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --apply --revision REVISION
miniperf compile examples/journey/guidance.yaml --scenario reader
miniperf plan examples/journey/guidance.yaml --scenario reader --explain
```

Keep the updated YAML, lock and referenced `flow-snapshots` directory together. Later, to take a wording fix alone, preview with `--only style.md --show-source`. Repeat `--only style.md` when applying with the new revision. Recompile the scenario. The reservation flow stays on its reviewed copy even if the upstream file changed.
