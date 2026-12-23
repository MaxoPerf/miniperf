# Replay a reviewed set of actions
<!-- navigation {"short":"Replay a reviewed set of actions","group":"ai"} -->

Choose which instructions to resolve at launch. Check the approved actions and dependencies before freezing the project.

To compile a plain sentence you need an AI provider. Set one up once with `miniperf ai use`. Explicit steps and saved locks need none.

## Understand a frozen run

Commit the YAML, its dependencies and the reviewed lock together. Compilation records per-scenario hashes for resolved flows, instruction files, page maps, declared datasets, browser uploads, referenced tools and their static local JS or TypeScript imports. A change to one flow invalidates its consumers. Use `compile --scenario NAME` to refresh a selected lock, then inspect the diff. A changed CSV affects every scenario because datasets are loaded at project scope.

Local imports must use literal paths. The lock cannot capture the contents of a remote service, an interpreter found on PATH, generated code or the complete package tree. Use package-manager locks and a pinned execution environment as well. Keep credentials outside the source and use named bindings. A hash comparison detects drift but cannot establish who approved a lock.

With [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), a compiled decision evaluates its reviewed rule on fresh evidence. A runtime decision still requires an explicitly authorized evaluator on each visit. Use `miniperf run journey.yaml --frozen --strict-replay` to forbid live inference; a runtime question in any path, even one you expect to skip, prevents the run from starting.

## Keep a reviewed action when switching to Runtime AI

A button can have a reliable selector on one deployment and change on another. Keep the instruction and your edited locator list together in [twins.yaml](../../examples/api/journey/twins.yaml). A single step ID identifies both choices.

```yaml
- id: reserve-book
  ai:
    mode: compiled
    action: act
    instruction: Click the Reserve book button
    compiled:
      - click:
          locators:
            - {by: id, value: reserve}
            - {by: css, value: "button#reserve"}
- id: check-reservation
  ai:
    instruction: Verify the status and the Reserve book button label
    compiled:
      - id: status
        assertText:
          locators:
            - {by: id, value: reservation-status}
            - {by: css, value: "output#status"}
          expected: Reserved
      - id: button
        assertText:
          locators:
            - {by: id, value: reserve}
            - {by: css, value: "button#reserve"}
          expected: Reserve book
```

The two lists answer different questions.

* **What runs?** MiniPerf runs each item in `compiled` from top to bottom. Both `assertText` checks must pass. If the first one fails, the second is skipped. Use a list even for a single action. Existing one-action mappings still work.
* **Where does it run?** Each `locators` list names one element. For reads and assertions, MiniPerf waits for a match, then picks the first attached match in the order you wrote. Here the fixture lacks `reservation-status`, so the first assertion uses `output#status`. If the preferred element exists but its text is wrong, the assertion fails. MiniPerf never retries an interaction on another element after dispatch.
* **What if the preferred button is disabled?** Clicks try alternatives in order until one is enabled, stable and reachable by the pointer. Text entry looks for a visible, enabled, editable control. A positive wait succeeds when any alternative meets the condition. A negative wait requires all alternatives to clear it. For example, a `notclickable` wait keeps checking while any button is clickable. A slow browser response alone cannot satisfy that wait. If the result stays uncertain at the deadline, the wait fails.
* **Which selector syntax?** Use `css: "output#status"` for a single selector. For alternatives use `locators` with `by: id`, `name`, `css`, `xpath` or `linktext`. You can reuse the same list through a [page map](page-map.md#bind-an-ai-action-to-a-page-map).

With the library fixture running, use these commands from the repository root.

The file [`twins.yaml`](../../examples/api/journey/twins.yaml):

<!-- file: examples/api/journey/twins.yaml -->
```yaml
# Keep two distinct checks under one instruction
# The first compiled instruction clicks the Reserve book button. The second keeps
# the child IDs status and button. Each child has its own locator order and
# expected text.
version: 1
scenarios:
  reserve:
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve-book
        ai:
          mode: compiled
          action: act
          instruction: Click the Reserve book button
          compiled:
            - click:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
      - id: check-reservation
        ai:
          instruction: Verify the status and the Reserve book button label
          compiled:
            - id: status
              assertText:
                locators:
                  - {by: id, value: reservation-status}
                  - {by: css, value: "output#status"}
                expected: Reserved
            - id: button
              assertText:
                locators:
                  - {by: id, value: reserve}
                  - {by: css, value: "button#reserve"}
                expected: Reserve book
```

```sh
miniperf plan examples/api/journey/twins.yaml --explain
miniperf compile examples/api/journey/twins.yaml --progress
miniperf run examples/api/journey/twins.yaml --frozen --json
```

Expect two active AI steps, two `pinned` decisions and one completed iteration. The results group `check-reservation.status` and `check-reservation.button` under `check-reservation`. The compiler preserves locator order and makes no inference call for this action. The same applies in `auto` mode. Remove the pin before choosing `compile-on-run`.

## Compile a guest checkout

The [MaxoMart project](../../examples/api/journey/checkout.yaml) opens Eco Handbook and asks a visual evaluator to inspect its photo. For `Perform checkout`, the agent infers the fields from the [store guide](../../examples/api/journey/maxomart.md) and proposes fictional values at compile time. [Connect your agent](../../docs/local-agents.md) and run these commands with the MiniPerf CLI and Chrome.

The file [`checkout.yaml`](../../examples/api/journey/checkout.yaml):

<!-- file: examples/api/journey/checkout.yaml -->
```yaml
# One guest order with a visual check
# The store guide applies to every AI step. Let the compiler choose synthetic
# details for checkout. Save the confirmation after the order.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
miniperf compile examples/api/journey/checkout.yaml --compile-provider codex
# Inspect checkout.lock.yaml before submitting a synthetic order.
miniperf run examples/api/journey/checkout.yaml --frozen --runtime-provider codex --json
```

Write the photo check as one line.

```yaml
- ai: Verify the photo shows a person facing a mountain lake.
```

With the default `auto` mode, the compile provider can decide that this needs a fresh look at the pixels. The Lab’s Compiled tab shows the result as `mode: runtime`. Review the generated lock for `runtime: assert` and check `miniperf plan examples/api/journey/checkout.yaml --explain` for `runtime (lock)`. Use a lock 1.2.0 reader. If the compiler chose a text check instead, set `mode: runtime` explicitly to require visual evaluation and recompile.

Each replay sends fresh evidence to your selected vision provider. Review the page and provider before running. The compiler can defer only a read-only assertion during offline compilation. Live compilation, tool use, typing and other runtime operations require explicit configuration.

When the Lab shows `compiled`, MiniPerf can replay that list directly in `auto` mode. You can omit `action` for these steps. At runtime, omitting it means `assert`. Specify `action: act` for a live click, `action: type` with `input` for typing, or `action: read` to extract a value.

The recorded checkout expands into 21 ordered actions. Fresh compilation can differ. Check the subtotal, all eight field bindings and the single order submission. The photo assertion still calls your visual provider on every run. If confirmation fails after submission, check the order before retrying.

Use `instruction` for the goal and `directives` for optional guidance. A short step like `- ai: Open Eco Handbook` is shorthand for an instruction. The guest scenario loads the public store guide once with `directives: [{file: maxomart.md}]`. Only checkout adds `Guest only` and `Verify $73.42`. Review the explicit price assertion to see what the replay enforces.

Compiling from page evidence works with an empty store guide only if the directive names the selector, quoted: `'Verify $73.42 in [data-testid="cart-subtotal"]'`. The shipped `maxomart.md` already names it. Use a journey 1.8.0 reader for file directives. Use `ai.data: synthetic` with a journey 1.7.0 or newer reader to generate public test data. Review the proposed fields and values before replay. Each generated fill needs a unique simple CSS ID. Values are 1–256 characters with fewer than 12 digits. Use demo payment controls only. The lock saves the chosen values, so frozen runs reuse them. Compile reads the form fields from the page when you pass `--allow-generated --share-page` (or `--live`), or from the provider offline, so the source does not need a field map. Tools are not supported.

For exact values, use `ai.formInputs` or `ai.form-inputs` instead. Map each simple CSS ID to a literal string. Quote values with leading zeros. Each field must be typed once with its matching value. The compiler receives local input markers instead of these values; the lock binds the values locally. Keep credentials and real payment data out of both. Omit the mapping for inline compiled actions, tools and runtime AI. In a browser pass the mapping is accepted with `--allow-generated`.

### Compile an instruction on every run

Choose `mode: compile-on-run` for fresh resolution on each run. When one instruction must generate several actions, set `ai.action` to an ordered list. This [example](../../examples/api/journey/compile-on-run.yaml) requires one click followed by two text checks.

```yaml
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: Reserve a book and check the reservation status and button label
    directives: [Check both controls]
```

MiniPerf asks the compiler once for the list. It checks the number, order and kind of actions before executing that group or replacing the lock. A single check with two fallback locators still counts as **one** check. The [SDK example](../../examples/api/journey/compile-on-run.mjs) tries an ID and then CSS for the first check. The second uses CSS directly.

The list accepts 1–40 entries from `click`, `type`, `assertText` (also `assert-text`), `press`, `wait` and `go`. Use a reader supporting journey project schema 1.4.0. Generated values and targets can still change. Review them separately, especially when two checks share a kind. For exact targets and text, use a reviewed `compiled` list. Keep the scalar `action: assert` when the compiler may decide how many text checks to generate.

Use the action list in auto, compiled or compile-on-run mode without `ai.input` or `ai.compiled`. Runtime mode also supports explicitly authorized ordered actions: `click`, `assertText`, `type`, and typed `go`, `press` or `wait` entries with their arguments. Each action needs its own fresh observation and the exact operation and arguments must be authorized. In a browser pass (`--live`, or `--allow-generated --share-page`), a list can contain text checks alone or start with one click followed by up to 39 text checks. Split additional clicks into separate instructions so each one uses a fresh observation. Compile other sequences offline.

For a live run against the example server, replace the AI step in the example with this one. Start the instruction with an explicit click and supply the selectors and expected text for the checks.

```yaml
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: >-
      Click Reserve book, then check that output#status reads Reserved
      and button#reserve reads Reserve book.
```

Use [the browser pass flags](compile-review.md#compile-against-a-live-browser) including `--share-page --allow-generated`. MiniPerf shares the page evidence (URL path, target names, form labels, heading selectors) before the click. It validates the whole response before clicking and runs both checks locally without sending the resulting page to the compiler. An SDK compiler receives `page.targets` and the rest of the [page evidence](compile-review.md#page-provider-contract). Return a list starting with `{click: selectedTarget}` using the exact role and name from the list, followed by two `assertText` actions. Check-only lists need `--allow-generated` and receive no page evidence.

Start `node examples/api/journey/server.mjs` and run `node examples/api/journey/compile-on-run.mjs` in another terminal. Look for two successful runs with `calls` increasing from 1 to 2. No model key is required. The callback runs during compilation, before the virtual users start. To decide from a live observation during each iteration, use runtime mode.

Inspect the instruction and directives before sending them to any provider. A previous lock cannot authorize the next generated actions. Only use `--allow-generated` or SDK `allowGenerated: true` when you trust the compiler to produce actions for immediate execution. For frozen replay, switch to compiled mode, replace the action list with the appropriate scalar intent (for example `action: act` for a mixed group), put the reviewed actions in the ordered `compiled` list and compile again.

### Replay a reviewed form without a provider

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

### Save a frozen copy

After the [two fresh runs](#compile-an-instruction-on-every-run), review the source, flow files and `examples/api/journey/compile-on-run.lock.yaml`. Check the destinations, inputs and selectors for each invocation. Expect one click and two text checks in order. Previewing a copy does not imply approval of the provider's choices.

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
          instruction: Reserve a book and check the reservation status and button label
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

#### Review a scheduled MCP call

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

MiniPerf only produces this summary for a closed set of fixed, versioned tunnel resources. Optional model calls, hooks, other tool types or unused declarations can prevent it. An absent summary tells you nothing about whether the project needs tools. Always check `plan.permissions`. This example still requires `tools` and a trusted local binding. Matching development releases allow [separately approved fixed resource reads](../../docs/journeys.md#approve-fixed-mcp-resource-reads) on one deterministic worker. Follow the [local replay guide](project-tools.md#bind-an-mcp-server-through-a-tunnel) using the copy to execute the two reads.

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

### Switch a reviewed step to runtime

In the [compiled example](../../examples/api/journey/twins.yaml), change the first `mode` to `runtime` and repeat the plan and compile commands. The plan now identifies the compiled action as inactive. Supply an explicit runtime provider to run the test. Review what the provider will see before sharing any page. The inactive action is removed from the runtime step. A failed runtime decision ends the step without executing the saved click. Restore `compiled` and recompile to switch back. Each edit invalidates frozen replay until the lock matches again.

| Runtime action | Supported compiled alternative | Shared data |
| --- | --- | --- |
| `act` | A click or a sequence of clicks, typing and checks | Step ID and label |
| `assert` | `assertText`, `assertValue`, `assertTitle`, `assertPageContains` | The expected value belongs to the compiled assertion |
| `type` | `type` | Use the same input or variable reference in both forms |
| `read` | `storeText`, `storeValue` | Set a single `save` on the enclosing step |

The `check-reservation` step in `twins.yaml` omits both fields. The two `assertText` entries check separate elements. Each locator list gives fallback selectors for one element. To switch this step to a live AI check, add `mode: runtime`. Older engines that require an action for pins can use `action: assert` in the compiled step too.

A pinned `type` already contains its value. If you also set `action: type`, supply the same value in `input`. A pinned `storeText` or `storeValue` still needs a single `save` on the step.

Use up to 40 actions per compiled list. Give children unique IDs starting with a letter, or let MiniPerf number them from 1. Run `miniperf compile examples/api/journey/twins.yaml --live --until check-reservation.status` to replay the prerequisites through the first check. Use `--step check-reservation.button` to select the second check. Recompile the complete file before frozen replay. An authored list is a pin, so selection never asks a model to rewrite it.

For a mixed sequence, the following example assumes a login form and two configured variables.

```yaml
- id: login
  ai:
    mode: compiled
    action: act
    instruction: Sign in and check the welcome message
    compiled:
      - type:
          locators: [{by: id, value: username}, {by: name, value: user}]
          value: "${username}"
      - type:
          locators: [{by: id, value: password}, {by: name, value: password}]
          value: "${password}"
      - click:
          locators: [{by: id, value: submit}, {by: css, value: "form button[type=submit]"}]
      - assertText:
          locators: [{by: id, value: welcome}, {by: css, value: ".welcome"}]
          expected: Welcome
```

Treat inactive forms as project source. They travel with the YAML during exchange. Use variable references for sensitive data. Scripts and nested actions are rejected even when inactive.

### Generate repeated assertions with a provider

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

Pass the matching ID to the validator above. Parse YAML for the project and lock. Use `JSON.parse` for the bundle. Keep generated files byte-for-byte intact. Configure the editor by filename for generated files so adding an editor comment cannot change a reviewed revision.

A valid shape cannot prove that action hashes match, that a tool call came from the project, or that files have stayed unchanged. Compare the bundle with the reviewed revision using `miniperf project inspect library.json --frozen --revision REVISION --json` before replay. Replace `REVISION` with the digest you reviewed during packing. If inspection fails, restore the reviewed source and lock or compile again and review the changes.

## Check the example

Inspect the plan for [reviewed-form.yaml](../../examples/api/journey/reviewed-form.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

```sh
miniperf plan examples/api/journey/reviewed-form.yaml --explain
```

Inspect the execution plan for reviewed-form.yaml.

[Intent YAML reference](https://miniperf.io/library/ref-intent.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
