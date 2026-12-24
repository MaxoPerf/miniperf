# Replay compiled steps without a model
<!-- navigation {"group":"ai"} -->

Choose which instructions to resolve at launch. Check the approved actions and dependencies before freezing the project.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

## Understand a frozen run

Commit the YAML, its dependencies and the reviewed lock together. Compilation records per-scenario hashes for resolved flows, instruction files, page maps, declared datasets, browser uploads, referenced tools and their static local JS or TypeScript imports. A change to one flow invalidates its consumers. Use `compile --scenario NAME` to refresh a selected lock, then inspect the diff. A changed CSV affects every scenario because datasets are loaded at project scope.

Local imports must use literal paths. The lock cannot capture the contents of a remote service, an interpreter found on PATH, generated code or the complete package tree. Use package-manager locks and a pinned execution environment as well. Keep credentials outside the source and use named bindings. A hash comparison detects drift but cannot establish who approved a lock.

With [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), a compiled decision evaluates its reviewed rule on fresh evidence. A runtime decision still requires an explicitly authorized evaluator on each visit. Use `miniperf run journey.yaml --frozen --strict-replay` to forbid live inference; a runtime question in any path, even one you expect to skip, prevents the run from starting.

## Replay a reviewed form without a provider

Use [reviewed-form.yaml](../../examples/api/journey/reviewed-form.yaml) with a journey 1.14.0 or newer reader. Start the library server in a separate terminal with `node examples/api/journey/server.mjs`, then run these commands from the repository root.

The file [`reviewed-form.yaml`](../../examples/api/journey/reviewed-form.yaml):

<!-- file: examples/api/journey/reviewed-form.yaml -->
```yaml
# Replay a keyboard reservation from reviewed actions
# The receipt list opens /record, waits up to five seconds for a clickable button
# and sends Enter. The wait and press each fall back from the reserve-book ID to
# #reserve.
version: 1
scenarios:
  reserve:
    steps:
      - id: receipt
        ai:
          instruction: Open the book, reserve it with Enter and confirm the status
          compiled:
            - go: http://127.0.0.1:41417/record
            - wait:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                condition: clickable
                timeout: 5s
            - press:
                locators:
                  - {by: id, value: reserve-book}
                  - {by: css, value: '#reserve'}
                key: Enter
            - assertText:
                locators:
                  - {by: id, value: status}
                  - {by: css, value: output}
                expected: Reserved
            - assertText: {css: '#reserve', expected: Reserve book}
```

```sh
miniperf compile examples/api/journey/reviewed-form.yaml --json
miniperf run examples/api/journey/reviewed-form.yaml --frozen --json
```

The example opens a book, waits for the reservation button, presses Enter and runs two text checks. Expect five steps and one completed iteration with zero failures. Neither command needs a model key.

The first selector in each list deliberately misses. The second matches the button. The wait checks for a clickable button. The key press picks the first attached match in list order and sends Enter once. A failed key press stops the test. MiniPerf never retries it on another element.

```yaml
- wait:
    locators:
      - {by: id, value: reserve-book}
      - {by: css, value: '#reserve'}
    condition: clickable
    timeout: 5s
- press:
    locators:
      - {by: id, value: reserve-book}
      - {by: css, value: '#reserve'}
    key: Enter
```

Inside a reviewed `compiled` list, use `wait: {locators: [...]}` for a visible wait with the browser timeout. For a shared page element that defines CSS or a locator list, use `press: {target: form.reserve, key: Enter}` and `wait: {target: form.reserve, condition: clickable, timeout: 5s}`. Choose one selector source per action. For MaxoPerf CLI imports, keep at most eight locators per action. The editor can also reuse an existing saved page element for an active compiled sequence. Use inline selectors to retain the sequence as a runtime alternative.

## Save a frozen copy

After the [two fresh runs](switch-modes.md#compile-an-instruction-on-every-run) (`node examples/api/journey/compile-on-run.mjs` with the library server running), review the source, flow files and `examples/api/journey/compile-on-run.lock.yaml`. Check the destinations, inputs and selectors for each invocation. Expect one click and two text checks in order. Previewing a copy does not imply approval of the provider's choices.

The file [`compile-on-run.yaml`](../../examples/api/journey/compile-on-run.yaml):

<!-- file: examples/api/journey/compile-on-run.yaml -->
```yaml
# Require a fresh click and two checks
# The receipt instruction sets compile-on-run and lists click followed by
# assertText twice. The directive asks for both the reservation status and button
# label.
version: 1
scenarios:
  reserve:
    steps:
      - go: http://127.0.0.1:41417/record
      - id: receipt
        ai:
          mode: compile-on-run
          action: [click, assertText, assertText]
          instruction: Reserve the book and check that the status says Reserved and the button says Reserve book
          directives: [Check both controls]
```

```sh
miniperf project freeze examples/api/journey/compile-on-run.yaml --json
```

Expect `instructions: 1` and `actions: 3`. Set `INPUT_REVISION` to the reviewed preview's `revision`. Set `FROZEN_REVISION` to its `frozenRevision`. Leave the sample server running for the last command.

```sh
miniperf project freeze examples/api/journey/compile-on-run.yaml --output reviewed --revision "$INPUT_REVISION"
miniperf project pack reviewed/compile-on-run.yaml --output reviewed.json --revision "$FROZEN_REVISION"
miniperf project inspect reviewed.json --frozen --revision "$FROZEN_REVISION"
miniperf run reviewed/compile-on-run.yaml --frozen --project-revision "$FROZEN_REVISION"
```

The copy marks each pinned browser action `mode: frozen`, so a pin that no longer matches the page fails instead of asking a provider to repair it, even when you omit `--frozen`. A copy that uses `mode: frozen` needs journey schema 1.25.0 or later. Copies written before this change keep `mode: compiled` and still replay, but can still repair a broken pin unless you pass `--frozen`.

If your local compiler used an MCP server or a project module, look for `compilerToolsOmitted: true` in the freeze preview. MiniPerf removes compiler grants, the tool registry and MCP configuration from the copy when no execution still references them. Files used only by the compiler stay on your machine. The original keeps its grants so you can compile again.

If replay still needs tools, `compilerNamespacesOmitted` counts the compiler-only namespaces removed. MiniPerf keeps declarations needed by direct calls, scheduled calls, hooks and runtime lookups, including servers shared by multiple namespaces. Review the copied instructions, generated actions and other assets for sensitive data before upload.

### Review a scheduled MCP call

Try the [tunnel project](../../examples/api/journey/mcp-tunnel.yaml) from the repository root. You can perform the entire review with the warehouse server stopped.

The file [`mcp-tunnel.yaml`](../../examples/api/journey/mcp-tunnel.yaml):

<!-- file: examples/api/journey/mcp-tunnel.yaml -->
```yaml
# Read an MCP resource through a named tunnel
# The warehouse server expects version 1.0.0 at /mcp through the stock tunnel. The
# policy function pins one resource URI. The scenario reads it directly and through
# an AI instruction.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      tunnel: stock
      path: /mcp
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
scenarios:
  policy:
    steps:
      - call: inventory.policy
        save: policy
      - assert: {expression: "policy === 'Reserve only books in stock.'"}
      - ai:
          instruction: Call inventory.policy
          tools: [inventory.policy]
        save: reviewed
      - assert: {expression: "reviewed === policy"}
```

```sh
miniperf compile examples/api/journey/mcp-tunnel.yaml
miniperf project freeze examples/api/journey/mcp-tunnel.yaml --json
```

Expect `scheduledCalls: 1`. The `Call inventory.policy` instruction stays in the copy with its exact grant and a new native lock. The server will run at execution time. Check the preview and set `INPUT_REVISION` and `FROZEN_REVISION` from its two revision fields.

```sh
miniperf project freeze examples/api/journey/mcp-tunnel.yaml --output stock-copy --revision "$INPUT_REVISION"
miniperf project pack stock-copy/mcp-tunnel.yaml --output stock.json --revision "$FROZEN_REVISION"
miniperf project inspect stock.json --frozen --revision "$FROZEN_REVISION" --json
```

The preview's `resourceReview.sha256` should match `plan.mcpResources.sha256`. Inspect the names and aliases in `plan.mcpResources.reads`. For this example, `worker` is 2 because one direct step and one scheduled step read the same policy. `evidence` is 0 because neither sends the result to an AI evaluator. These counts describe the expanded steps. Loops, branches and virtual users can change how often they run.

MiniPerf only produces this summary for a closed set of fixed, versioned tunnel resources. Optional model calls, hooks, other tool types or unused declarations can prevent it. An absent summary tells you nothing about whether the project needs tools. Always check `plan.permissions`. This example still requires `tools` and a trusted local binding. Matching development releases allow [separately approved fixed resource reads](mcp-resources.md#approve-fixed-mcp-resource-reads) on one deterministic worker. Follow the [local replay guide](mcp-resources.md#bind-an-mcp-server-through-a-tunnel) using the copy to execute the two reads.

Use the new revision when transferring the copy to MaxoPerf. The original still compiles on each run. Packing and inspection are local. Hosted admission checks the release, permissions and bindings separately.

The [SDK example](../../examples/api/journey/freeze.mjs) supports the same two steps. Run `node examples/api/journey/freeze.mjs` to preview, then pass the reviewed input revision and a new directory. Agents can use [the assistant or local MCP](../../docs/assistants.md#save-a-reviewed-compilation).

```js
import {previewJourneyFreeze,freezeJourney} from '@maxoperf/miniperf';

const preview = await previewJourneyFreeze(file);
if (preview.revision !== approvedInputRevision) throw Error('Review the changed project');
const copy = await freezeJourney(file, 'reviewed-copy', approvedInputRevision);
console.log(copy.frozenRevision);
```

MiniPerf validates the complete lock, expands each flow call separately and writes ordered `ai.compiled` arrays. Effective guidance stays with each instruction. The copy has a new lock and standalone steps. Keep the original to edit shared flows, preserve comments or recompile later. Runtime AI remains active with its inactive alternatives and still needs an evaluator. Freezing never runs a test, sends a prompt or grants tool access.

Use a new directory and include every scenario in the execution list. Recompile the full project after a partial compile or a change to the source, dataset or flow. The export stops on a damaged lock or any difference between reviewed and replayed actions. Keep files private because they can contain instructions and literal values.

## Generate repeated assertions with a provider

If you want a provider to write the checks, leave out `compiled`. Describe each expected result and its selectors. This example uses the library fixture after reserving the book.

```yaml
- id: check-reservation
  ai:
    mode: compiled
    action: assert
    instruction: >
      Check that output#status says Reserved. Try ID reservation-status first,
      then CSS output#status. Also check that the button says Reserve book.
      Try ID reserve first, then CSS button#reserve.
```

Compile and inspect the lock before frozen replay. For this instruction, look for two separate `assertText` entries with the expected text and selector order from the [reviewed example](../../examples/api/journey/twins.yaml). A model can omit a check or choose the wrong selector. Pin the reviewed list in the YAML when you need the exact checks on every run. Generated `action: assert` steps accept text assertions only. A generated click, navigation or input fails validation.

In a browser pass, `--allow-generated` permits immediate execution of the generated checks. A check-only line sends the instruction and directives without page content. Explicit tool grants remain separate. Interactive selection of a click target in a browser pass still binds one observed element per decision.

If you originally generated actions with a provider, the lock can retain them under `inactive` while a runtime instruction or an explicit pin is selected. Restore the exact previous instruction, mode, preceding steps and dependencies to reuse that entry. A changed selector or dependency can require compilation again. The same review requirement applies to restored model actions. Commit the reviewed lock with the source. Older builds with a strict lock reader may reject the optional `inactive` field.

## Compare and restore compiled actions

Suppose a new compilation of `browse` clicks the wrong button. You saved the earlier project with `project pack` as `known-good.json`. To switch back to its reviewed actions and compiler answers while keeping your current YAML, compare the two versions first.

Your `miniperf.yaml` holds a scenario named `browse`, for example:

<!-- file: miniperf.yaml -->
```yaml
# Browse a category and open a product
version: 1
browser: {name: chrome, viewport: {width: 1600, height: 1000}}
scenarios:
  browse:
    directives: [{file: maxomart-shop.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog
      - ai: Open the Books category
      - ai: Check the heading is Books
      - ai:
          mode: runtime
          instruction: Ensure at least 6 items are available on screen
      - ai: Open the first product
      - ai: Check the title is Advanced Novel
```

```bash
miniperf project activate known-good.json miniperf.yaml --scenario browse --json
miniperf project activate known-good.json miniperf.yaml --scenario browse --show-source
```

The default comparison lists changed step IDs, their active or inactive state and their input and output hashes. Use `--show-source` privately to review selectors, literal values, provider names and answers. It can expose sensitive data. Check the bundle came from a trusted source. A valid digest alone gives no information about its author.

Copy the **comparison** field `revision` into the next command. Use a fresh JSON filename for the backup.

```bash
miniperf project activate known-good.json miniperf.yaml --scenario browse --apply --revision REVIEWED_HASH --backup before-switch.json
miniperf compile miniperf.yaml --scenario browse --frozen
```

Activation backs up the current project and replaces its compilation lock. It never calls an AI provider, runs the test or opens a browser. The returned `active` hash identifies the resulting project. Keep the backup private because it contains project files. Use the same preview and apply commands with `before-switch.json` and a new backup filename to reverse the change. Omit `--scenario` in both commands to select all scheduled scenarios in the archive.

If the instructions, earlier actions or dependencies no longer match, activation stops. Either recompile against your edits or use `project unpack` to restore the complete earlier project into a new directory. Use unpack for an incomplete backup or one without a lock, too. The [SDK example](../../examples/api/journey/activate.mjs) accepts the same inputs in two calls.

```bash
node examples/api/journey/activate.mjs miniperf.yaml known-good.json browse
node examples/api/journey/activate.mjs miniperf.yaml known-good.json browse REVIEWED_HASH before-switch.json
```

See [agent approval](../../docs/assistants.md#review-a-compilation-with-an-agent) and [how activation checks the lock](../../docs/journey-internals.md#verify-a-compilation-before-activation).

## Check generated locks and bundles

Use separate schemas for the three files a developer or agent encounters. Run these commands in the directory containing the project.

```sh
miniperf project schema project > journey.schema.json
miniperf project schema lock > lock.schema.json
miniperf project schema bundle > bundle.schema.json
```

| File | Catalog ID | What to check |
| --- | --- | --- |
| `miniperf.yaml` | `journey-project` | Scenario, hook, browser and step structure |
| `miniperf.lock.yaml` | `journey-lock` | Compiler, scenario pins, active and inactive actions and live choices |
| JSON from `project pack` | `journey-bundle` | File map, entry, binding names and revision format |

Set `id` in the [validation script](agent-edits.md#configure-an-offline-yaml-editor) to the matching catalog ID. Parse YAML for the project and lock. Use `JSON.parse` for the bundle. Keep generated files byte-for-byte intact. Configure the editor by filename for generated files so adding an editor comment cannot change a reviewed revision.

A valid shape cannot prove that action hashes match, that a tool call came from the project, or that files have stayed unchanged. Compare the bundle with the reviewed revision using `miniperf project inspect library.json --frozen --revision REVISION --json` before replay. Replace `REVISION` with the digest you reviewed during packing. If inspection fails, restore the reviewed source and lock or compile again and review the changes.

## Understand a changed lock

The adjacent lock has one entry per compiled scenario. It records the scenario source digest, dependency hashes and ordered AI entries. Each AI entry includes its identifier, input digest, provider, generated actions and output digest. The input digest incorporates previous actions. Changing a navigation step can invalidate later instructions even when their wording stays the same.

An explicit compile records every selected scenario, including explicit steps with no AI entries. A self-contained project of explicit steps can run frozen without a lock. Once a lock exists, frozen replay checks every selected scenario before sending traffic. If an older lock omits a scenario, or you renamed one, recompile the project and review the updated lock before replay.

A compile stages selected scenarios until inference and dependency checks finish. It checks the current lock again, updates only changed scenarios and validates the full replacement before renaming a temporary file. Untouched scenarios retain their original bytes, including comments and line endings. This protects the previous document if a later scenario fails. Before dispatch, a changed lock file triggers a comparison of the compiler and selected scenario entries. Changes to other entries can merge at publication. Use one writer per project in CI. The local check and rename do not provide a cross-process file lock.

| Symptom | Inspect | Recovery |
| --- | --- | --- |
| Frozen dependency drift | Changed paths in the diagnostic | Restore the reviewed files or compile again and review the diff |
| Stale prerequisite | Earlier actions in the selected scenario | Compile through the affected step with `--until`, then finish the full scenario |
| Superseded compilation | Another writer's lock change | Keep both source revisions, reconcile edits and rerun the preview |
| Inference required offline | Unresolved instruction and inherited directives | Write an explicit action or review the provider before enabling inference |
| Generated actions require review | Actions and provider in the lock | Inspect targets and typed values, then replay with `--frozen` |

A frozen compile prevents new compilation work. Runtime AI, HTTP calls, browser actions and trusted tools can still run. For a provider-free test, check for runtime instructions too. Never rely on a failed compile to undo a tool's external effects.

## Check the example

Run [reviewed-form.yaml](../../examples/api/journey/reviewed-form.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

```sh
miniperf run examples/api/journey/reviewed-form.yaml
```

[Intent YAML reference](https://miniperf.io/library/ref-intent.html)
