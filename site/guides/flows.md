# Reuse a flow and trace its AI directives

A shared reservation can use the same click and status check in several scenarios. Each caller can add context, choose a mode and pin a reviewed version. Start with one call, then follow a value through two nested API flows.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

Use Node.js 22.12 or later, Chrome and the MiniPerf CLI. Keep the unpacked examples together. From the directory containing `examples`, start the [library server](../../examples/api/journey/server.mjs) in one terminal and run the other commands in a second terminal.

```sh
node examples/api/journey/server.mjs
```

## Follow the call into the flow

The [reader project](../../examples/api/journey/guidance.yaml) opens the book page and gives the reservation call the ID `first`.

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

Open [reserve.yaml](../../examples/api/journey/reserve.yaml). Its `submit` step clicks the reserve button. An ordinary text assertion then requires **Reserved**. An AI directive can guide a model, but the explicit assertion enforces the result when the click comes from the saved lock.

The file [`guidance.yaml`](../../examples/api/journey/guidance.yaml):

<!-- file: examples/api/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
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

```sh
miniperf plan examples/api/journey/guidance.yaml --explain
miniperf plan examples/api/journey/guidance.yaml --explain --show-guidance
```

Use the second command only in a trusted terminal. It prints the actual text. The plan reports `steps[1] · compiled (call)` and points to `reserve.yaml` at `steps[0]`. The call’s mode overrides the workspace default. The directives accumulate in this order.

| Scope | What the click inherits |
| --- | --- |
| Workspace | [style.md](../../examples/api/journey/style.md) asks for labeled controls and unchanged settings |
| Project | Use English |
| Scenario | Use the catalog |
| Flow | Check status |
| Call | Reserve one copy |

Each nested flow adds its guidance before the corresponding call’s guidance. Step directives come next, then directives inside the AI object. The most specific explicit mode wins. Put shared directives alongside `ai` at workspace, project or scenario scope. A file path is relative to the YAML file that declares it.

Try a temporary rule by adding `--directive "Ignore recommendations"` to the second plan command. It goes last. To use it during execution, supply the same option to both compile and frozen replay. Keep secrets out of shared guidance, prompts and command history.

## Compile and replay one caller

```sh
miniperf compile examples/api/journey/guidance.yaml --preview --step first.submit
miniperf compile examples/api/journey/guidance.yaml
miniperf run examples/api/journey/guidance.yaml --frozen --json
```

The expanded ID combines the call and step IDs. The full scenario has three steps, including the final assertion. Expect one completed iteration with zero failures. A local agent can inspect the same call chain using the MCP tool `flow_resolve` with `path` set to `examples/api/journey/guidance.yaml` and `scenario` set to `reader`. The tool omits instruction and directive text.

## Bind parameters at the call

The [named flow example](../../examples/api/journey/named.yaml) resolves the file `flows/Read with identity.yaml` relative to the project. Its two required parameters have different types.

```yaml
# Pass the title as a literal and the password as a secret reference.
- ai: Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER
```

The quoted title contains a comma. The unquoted secret reference keeps the value outside the YAML. Check the packed manifest for `READER`, then use a dummy value with the local server.

The file [`named.yaml`](../../examples/api/journey/named.yaml):

<!-- file: examples/api/journey/named.yaml -->
```yaml
# Pass a quoted title and a secret to a flow
# The first “with” belongs to Read with identity. The next one introduces the
# arguments. Quotes keep New, with notes together. The unquoted secret reference
# binds PASSWORD to READER.
version: 1
scenarios:
  browse:
    steps:
      - ai: Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER
```

```sh
miniperf compile examples/api/journey/named.yaml
miniperf project pack examples/api/journey/named.yaml --json
READER=demo-reader miniperf run examples/api/journey/named.yaml --frozen --secret READER --json
```

## Return values through nested flows

The [catalog scenario](../../examples/api/journey/outputs.yaml) calls [find-book.yaml](../../examples/api/journey/flows/find-book.yaml), which calls [catalog-entry.yaml](../../examples/api/journey/flows/catalog-entry.yaml). The inner request extracts `id` from JSON and `format` from the Content-Type header. The outer flow saves them as `book` and `media`. The scenario gives those outputs local names.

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

The file [`outputs.yaml`](../../examples/api/journey/outputs.yaml):

<!-- file: examples/api/journey/outputs.yaml -->
```yaml
# Use a nested flow’s return values in a request
# The save mapping on find-book.yaml renames book to selected and media to
# responseType. The last request uses selected in its path and responseType in
# X-Catalog-Format.
version: 1
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: reader-${user.id}
scenarios:
  browse:
    steps:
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
miniperf compile examples/api/journey/outputs.yaml
miniperf run examples/api/journey/outputs.yaml --frozen --plain
```

Expect three successful requests in one iteration. The last request goes to `/books/17` with `X-Catalog-Format: application/json`. When a value is missing, trace the extraction name, each flow’s `outputs` list and the caller’s `save` mapping in order. Stop the server with Ctrl+C.

## Keep working values inside one call

Inside a flow file, a `flow.` name such as `save: flow.draft` belongs to that call. This covers conditions, hook saves, directives and instruction files of the flow. The caller, a nested flow and the next call do not see it. Pass it to a nested flow as an argument, or return it through `outputs`. A loop around one call keeps its value between passes, so set the value before you read it. `step.` values last for one step, and `user.` values follow the virtual user across flows. `flow-detach` stops on a flow that uses these names, because the detached steps would share them.

## Read an input before the flow writes it

A flow can read a value, then replace it. Pass the initial value with `with`. Once all branches have assigned the value, later steps use the result. If only one branch assigns it, or a loop could be empty, point the input at an initialized variable so either path has a value.

For example, suppose `flows/maybe.yaml` declares `outputs: [order]` and updates `order` only when the cart changes. The caller has already extracted a `purchase` ID. Use the same variable for the fallback and the result.

```yaml
- use: maybe
  with:
    order: '${purchase}'  # Keep the prior ID when the branch is skipped.
  save: purchase          # Replace it when the flow returns a new ID.
```

A literal fallback could hide a new ID. MiniPerf rejects that ambiguous binding and suggests the variable to use.

## Pin the reviewed files

A snapshot preserves the shared source files a scenario uses. A lock records the compiled actions. Pinning changes the project, so try this on a working copy. Review the proposed contents of `reserve.yaml` and `style.md` before applying.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --show-source
```

Replace `REVISION` with the preview’s `revision` value. The separate `snapshot` field identifies the stored files.

```sh
miniperf project pin-flows examples/api/journey/guidance.yaml --scenario reader --apply --revision REVISION
miniperf compile examples/api/journey/guidance.yaml --scenario reader
miniperf plan examples/api/journey/guidance.yaml --scenario reader --explain
```

Keep the updated YAML, lock and referenced `flow-snapshots` directory together. Later, to take a wording fix alone, preview with `--only style.md --show-source`. Repeat `--only style.md` when applying with the new revision. Recompile the scenario. The reservation flow stays on its reviewed copy even if the upstream file changed.

For a nested flow from a workspace, package or Git export, check that each child pin includes the original source and revision. If an old snapshot uses a local path, [review the migration offline](../../docs/journeys.md#migrate-a-snapshot-that-used-local-child-paths) with both independently approved hashes. Keep the original archive for rollback.

## Check which action needs recompilation

Run with `--frozen` before updating the lock. A changed shared file stops the run before traffic. For dependencies that MiniPerf can trace, the diagnostic includes the affected scenario, step and source position. Check the named file and the caller before recompiling. A dependency without a known consumer requires a conservative refresh.

Recompile the affected scenario with `--changed` and inspect the lock diff. Earlier actions can keep their reviewed output if their inputs are unchanged. Recheck the frozen run and commit the source and lock together.
