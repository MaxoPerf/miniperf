# Reuse steps with flows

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

## Trace shared instructions and AI mode

From the checkout root, inspect the [guidance example](../../examples/api/journey/guidance.yaml). Planning expands the [reservation flow](../../examples/api/journey/reserve.yaml) and reads the [workspace instructions](../../examples/api/journey/style.md) without opening a browser, executing tools or contacting a model.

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
miniperf plan examples/api/journey/guidance.yaml --explain --json --show-guidance --directive "Ignore recommendations"
```

Look for `first.submit` in the JSON output. Its expanded path is `steps[1]`. Its source is `steps[0]` in `reserve.yaml`. The call selects compiled mode. By default the explanation includes source paths, step IDs and zero-based directive indexes. Only add `--show-guidance` in a trusted terminal because it prints the original guidance text.

The resolver appends guidance in order. Workspace settings come from the portable `workspace` section of the project. Next come project and scenario settings. At each nested call the flow contributes guidance before the calling step. Step settings precede settings inside the AI object. Within each scope, MiniPerf reads `directives` in list order. Mix short rules with files, for example `directives: [Guest only, {file: store.md}]`. Use literal paths relative to the declaring YAML file. Shared guidance reaches every AI step in its scope, including runtime checks. Keep secrets out of these files. Older projects can still use `instructions: [store.md]`. MiniPerf reads those files first. Repeat `--directive` to append temporary guidance in command order. The provider receives those lines before the instruction. A deterministic native action needs no model.

The most specific explicit mode wins in the same scope order. The default is auto. Workspace, project and scenario settings use `ai.mode`. Flows, calls and steps use `mode`. An explicit mode inside a step's AI object takes precedence over its outer step.

For a generated step like `- ai: Open Eco Handbook`, omit both `mode` and `action`. Add `action` if you want to constrain the generated actions. In runtime mode, omitting `action` means `assert`. This also applies when a step inherits runtime mode. Older readers before journey schema 1.10.0 need an explicit `action: assert`. When you write a `compiled` list, you can omit `action` too. MiniPerf runs each entry in order. An explicit `action` adds a constraint, such as allowing only assertions. A generated lock needs no change to the original step.

For a provider-generated text check in a browser pass (`compile --live` or `--allow-generated`), set `action: assert` or specify an all-`assertText` action sequence. That route generates checks without sharing page evidence. Other provider steps need permission to execute generated actions, and their selectors must come from the page or be written in the instruction. Runtime visual checks still default to `assert`.

`plan --explain` also names the layer that set each `config` key, such as `config.shop · from profiles.ci`. It prints no values.

Run `miniperf plan project.yaml --explain` before compiling. A short AI step in a flow that inherits runtime mode can only check the page. Choose `act` for a browser interaction, `read` to extract a value or `type` to fill a field. Supply a string `input` for `type`. If you meant to compile the step, override the inherited mode with `auto`. The planner checks these choices before the compiler can send an earlier instruction to a provider.

```yaml
# part of a file
scenarios:
  cart:
    ai: {mode: runtime}
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: {instruction: 'Click CSS [data-testid="product-card-eco-handbook"] a:not([aria-hidden])', mode: auto}
      - ai: Verify the product photo
```

If the planner points to a guidance key, check its scope. The `ai` settings on a workspace, project or scenario set the default mode. Put shared `directives` alongside those settings. Inside an AI step, use `instruction` for one goal and a list for `directives`. See [the complete example](../../examples/api/journey/guidance.yaml).

Pass the same temporary directives to compile and frozen replay. Changing them invalidates the affected lock. The source YAML stays unchanged. Keep secrets out of instructions and command history.

```js
import {planJourney} from '@maxoperf/miniperf';

const [scenario] = planJourney('examples/api/journey/guidance.yaml', {
  explain: true, directives: ['Ignore recommendations']
});
console.log(scenario.resolution);
```

Agents can call the local MCP tool `flow_resolve` with a workspace-relative `path` and optional `scenario`. It returns the resolution without instruction or directive text. Pass the expanded ID to `compile --step` after compiling its prerequisites.

## Call a named workspace flow

Put `Read with identity.yaml` in the project's `flows` directory as shown in the example and reference its name in [the scenario](../../examples/api/journey/named.yaml).

```yaml
# part of a file
scenarios:
  browse:
    steps:
      - ai: Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER
```

The first `with` belongs to the name. The next one introduces the arguments. Quote a value containing a comma with double quotes. Keep `secret:READER` unquoted so MiniPerf binds it at execution. The parameter `PASSWORD` must accept a secret. Use `var:NAME` to refer to a variable instead. The flow expands before compilation and this example requires no model.

Start `node examples/api/journey/server.mjs` in another terminal. Use only a dummy value with the local demo. Compile and preview the package before supplying that value.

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

```bash
miniperf compile examples/api/journey/named.yaml
miniperf project pack examples/api/journey/named.yaml --json
READER=demo-reader miniperf run examples/api/journey/named.yaml --frozen --output named-results
```

The manifest lists `READER`. Bind it separately in every workspace. For multiline calls or special characters, use the explicit `use` and `with` mapping with a named reference such as `PASSWORD: ${secret.READER}`.

## Return API values from nested flows

Use [the catalog scenario](../../examples/api/journey/outputs.yaml) when more than one caller needs the same lookup. The [inner flow](../../examples/api/journey/flows/catalog-entry.yaml) reads the book ID from the JSON body and the media type from a response header. The [outer flow](../../examples/api/journey/flows/find-book.yaml) uses the ID and returns both values under its own names. Each caller chooses the names to keep.

```yaml
- use: ./flows/find-book.yaml
  save: {book: selected, media: responseType}
- request:
    url: ${config.origin}/books/${selected}
    headers:
      X-Catalog-Format: ${responseType}
    status: 200
```

Start `node examples/api/journey/server.mjs` in one terminal. From the checkout root in another terminal, run the commands below.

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
miniperf run examples/api/journey/outputs.yaml --frozen --json
```

Expect one completed iteration with three successful requests. The final request goes to `/books/17` with `X-Catalog-Format: application/json`. Stop the fixture with Ctrl+C. Both `extract` and `extract-jsonpath` support output names. Avoid assigning the same destination to two outputs, including an output that keeps its original name.

## Suggest flow calls and detach them

```sh
miniperf project flow-suggest miniperf.yaml --scenario reader
miniperf project flow-suggest miniperf.yaml --scenario reader --apply --revision REVISION
miniperf project flow-detach miniperf.yaml --scenario reader --step 'steps[0]' --show-source
miniperf project flow-detach miniperf.yaml --scenario reader --step 'steps[0]' --apply --revision REVISION
```

`flow-suggest` compares runs of two or more top-level steps with the files in `flows/`, capturing `${parameter}` values. It lists a match only when the replacement expands to the same steps, modes and guidance. No model is involved. `flow-detach` replaces one call with its steps so you can edit them. Nested calls stay as calls, and the call's arguments, guidance and mode move onto the new steps. It stops if that cannot preserve the expansion, if the flow is external, or if comments or YAML anchors would be lost. A pinned scenario is rewritten from its reviewed bytes and its snapshot is updated. Recompile after either edit.

The SDK equivalents are `fetchFlowSources`, `previewFlowRewrite`, `compareFlowRewrite` and `applyFlowRewrite`. Agents can call `flow_suggest`, and `flow_rewrite` with write access and client confirmation. Agents cannot download sources.
