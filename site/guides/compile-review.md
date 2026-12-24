# Compile and review AI steps
<!-- navigation {"group":"ai"} -->

Inspect the plan and model capabilities before sharing a page. Limit the next compilation to the steps you want to change.

## Agent workflow

In a directory containing `miniperf.yaml`, use `miniperf plan --json` to inspect counts without starting a browser. Compile in the project directory and review the resolved actions and lock diff before running. For ambiguous text, select a provider explicitly. For example, with a compatible inference server already running locally, provide its actual model name in place of MODEL.

```sh
miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model MODEL
miniperf compile
```

A schema-valid model reply can contain extra actions. Review each target and effect. The CLI requires frozen replay for provider-generated actions unless you explicitly opt into immediate execution with `--allow-generated`. Runtime AI steps still require a provider at execution time. HTTP assertions send the status and masked body. Visual checks send browser evidence. Supply only the required environment bindings with repeated `--secret NAME` and `--env NAME`. Use `--api-key-env NAME` for a provider credential.

Runtime AI runs for every user and iteration, so it slows a load test and adds provider load. When `plan` or a local `run` (journeys and native `--executor` runs) sees runtime AI steps with more than 10 users, it prints one warning on standard error and leaves `--json` output on standard output unchanged. Managed assignments are not warned. Move the check to a compiled step: write the check as a plain sentence with an inherited compiled mode or an explicit assert or request, run `miniperf compile`, then replay with `--frozen`. Set `MINIPERF_RUNTIME_AI_WARN_USERS` to change the threshold of 10.

This development path supports local iteration and duration plans. Distributed control, full live-page compiler coverage, hosted guest inference, and deployed project synchronization still require separate qualification. The existing config-file CLI remains available for external script workloads.

## Diagnose and compile incrementally

If another compile updates the same scenario lock while you work, MiniPerf stops before dispatching further live steps or accepting an outdated provider answer. Review the newer lock and recompile if needed. Already dispatched actions cannot be undone. Changes to other scenarios can still merge.

The CLI and SDK stage all selected scenarios before replacing the lock file. If inference fails, a dependency changes during inference or another compile supersedes the proposed actions, the failed batch publishes no edits. A provider or tool may already have performed work. Check its effects before retrying.

Run these commands from `examples/api/journey` to target the `reserve` step in the library project.

```sh
miniperf doctor --json
miniperf ai discover --json
miniperf compile --preview --step reserve
miniperf compile --until reserve
miniperf compile --changed
miniperf compile --frozen
```

For automation, validate the final `--json` object against the [offline schema catalog](../../docs/schemas.md). Use `journey-plan` for `plan` (including `--explain`) and `journey-compile` for `compile` (including `--preview` and `--changed`). With `--executor`, both commands return `journey-native-summary`. These summaries include `schemaVersion: "1.0.0"`. Older builds omitted this field. Allow extra fields when reading summaries. With `--correlate`, use `journey-correlation-plan` or `journey-correlation-compile`. Both saved formats retain numeric `version: 1`.

Add `--progress` to see which instructions reuse a cached action, call a provider or defer to runtime. With `--progress --json`, stderr carries one JSON event per decision and stdout carries the final summary. The SDK equivalent is `compileJourney(file, { signal, onProgress: event => console.error(event) })`. Each event contains the scenario name, expanded step path, selected mode and decision. A provider call emits `inferring` before dispatch and `generated` after validation. With `--progress --json` each warning is a `{"warning":"..."}` line on stderr; otherwise warnings are plain text on stderr. Wait for successful completion before using the lock.

Discovery checks executables on PATH. Codex, Claude Code, Cursor and agy have visual runtime adapters. Discovery cannot verify your login or the selected model’s image support. Doctor checks local prerequisites without contacting a provider or launching a project tool.

A runtime visual decision belongs to one observation. If a target, link destination or form action changes during evaluation, `RUNTIME_AI_TARGET_CHANGED` records an operational failure. A stale pass or fail cannot decide the assertion. Wait for the page to settle before the visual step. Resolved destinations used for comparison stay in the browser.

### Select a step to compile

Use one selector at a time. Choose a single scenario with `--scenario` in a multi-scenario project. Select a leaf by unique ID, path or one-based ordinal. The ordinal counts all leaves, including non-AI steps in both branches. A step selection needs a current prefix. Use `--until` to rebuild prerequisites. Finish partial work with a full compile before frozen replay. Preview can use deterministic or cached actions and fails if inference is required.

## Review decisions with the SDK

Use the read-only planning functions before approving a run. They expand reusable flows so two identical prompts in different steps have distinct paths.

- `planJourneyPreparation(file, { signal })` lists the translations that could need a compiler. Keep this output private because it includes the instructions.
- `planJourneyOwners(file, { signal })` lists the effective mode, its source, and any resolved rule or action for each step. An unresolved operation needs another review after compilation.
- `planJourneyLive(file, { signal })` bounds live decisions across users and iterations. Mutually exclusive branches contribute the larger cost. An unresolved Auto step has no live permission.

After compiling, pass `prepared: true` to the last two functions to verify the lock and review the resolved operations and live budget. For example, a compiled order check compares the current response to the approved rule on every visit. The lock contains no answer to the question. None of these planning calls grants permission to run, sends traffic to your target or invokes a provider.

## Compile against a live browser

There is one `miniperf compile`. You never choose a compiler, only whether compile may run your journey in a browser. Without a terminal, plain `compile` sends no traffic to your target. On a terminal it asks before it opens a browser for a line that needs the page. With `--allow-generated` compile opens that browser without asking, only for a browser AI line that is still unresolved after cached, pinned, native and runtime lines are handled. Add `--live` to force a browser pass for every selected scenario, one after another, with one browser each. Sharing the page is on by default. `--no-share-page` turns it off and `--share-page` changes nothing. Read [how AI reads your page and acts](compilation.md#how-ai-reads-your-page-and-acts) for what is sent. Automatic passes never open tunnels, so bind tunnels with `--live`.

Use a disposable test environment with synthetic data. **A browser pass executes steps.** It can issue requests, click buttons and change server state before a lock is written. A later failure preserves the previous lock but cannot reverse earlier actions. Inspect the target before you retry. Page content such as button names and field labels is untrusted and can steer a model toward another visible control on the same origin, so compile against a test environment, not production.

Start the [library server](../../examples/api/journey/server.mjs) with `node examples/api/journey/server.mjs` in another terminal. From the repository root, compile [the browser example](../../examples/api/journey/live.yaml) once and check the lock before running it.

The file [`live.yaml`](../../examples/api/journey/live.yaml):

<!-- file: examples/api/journey/live.yaml -->
```yaml
# Resolve a reservation button by its visible name
# The Chrome scenario opens /record, assigns the ID reserve to Click Reserve book
# and checks the status using an ID followed by a CSS fallback.
version: 1
name: Live library
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - id: reserve
        ai: Click Reserve book
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: "output"}]
          expected: Reserved
```

```sh
miniperf compile examples/api/journey/live.yaml --live --progress
miniperf run examples/api/journey/live.yaml --frozen --json
```

On the first compile, Chrome opens the library page. The compiler matches `Click Reserve book` to one visible button by accessible name, clicks it and checks the status. Look for `role: button` and `name: Reserve book` in `examples/api/journey/live.lock.yaml`. The replay opens a new session and repeats the reservation. Both commands work without an inference account.

To let a model choose a target, change the instruction to `Select the reservation button` and point the command at your running local model. Replace MODEL with its served model name.

```sh
miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model MODEL
miniperf compile examples/api/journey/live.yaml --live --progress \
  --allow-generated
```

- `--allow-generated` lets compile open the browser, send what the page shows to the provider and act on the actions it returns, including generated actions from a lock. The built-in providers look and act as described in [how AI reads your page and acts](compilation.md#how-ai-reads-your-page-and-acts). Selectors are checked against the live page. Expected text must be quoted from your instruction.
- A line may take at most 10 rounds and 40 actions. Each round or look is one provider call. If a line stops, add selectors to the instruction.
- `--trust-tools` separately authorizes reviewed tools, executable paths and remote browser connections. Check the destination and tool sources first.

If an automatic pass reaches a step it cannot run (hooks, recordings, file or frame actions, or runtime click, type and read without `--evaluate-runtime`) and a line is unresolved, compile prints a warning with the reason and falls back to offline. `--live` fails instead. Compile also warns on stderr about lines compiled without page evidence, about runtime assertions, which are pinned but not checked during compile, and about a `Check` or `Confirm` sentence that produced no assertion. With `--json` these warnings stay on stderr and stdout is one JSON document.

Select one scenario and one browser with `--scenario` and `--browsers` when needed. The compiler runs one pass through the selected steps, regardless of load settings. Partial compilation replays prerequisites. Live mode supports browser and API actions, transactions, expanded flows, extraction, headers, trusted calls, assertions, branches and loops. Runtime steps require [explicit evaluation](loop-items.md#compile-through-runtime-ai-steps). Live mode accepts [reviewed page scripts](browser-sessions.md#run-reviewed-page-scripts) with explicit variable access. Use ordinary compilation for lifecycle hooks, frame switches, file actions and scripts without a `vars` mapping. Preview and frozen compilation cannot be combined with live mode.

The SDK uses the same path. This example operates on the original exact-name instruction.

```js
import {compileJourney} from '@maxoperf/miniperf';

await compileJourney('examples/api/journey/live.yaml', {
  live: true,
  signal: AbortSignal.timeout(30000),
  onProgress: ({path,decision}) => console.error(path,decision)
});
```

Pass `live: true` to force a browser pass, `live: false` for offline only, or omit it. Omitted, `compileJourney` runs a browser pass only when `allowGenerated` is true, `sharePage` is not `false`, no tunnels are bound, and a line needs page evidence. Pass `onWarning` to receive the fallback and unchecked-assertion notices.

## Require evidence for a visual check

When a visual check depends on a warehouse lookup, put the call inside the runtime step. MiniPerf asks the warehouse first and sends the result and screenshot together. The model can still misinterpret either one. For a strict stock threshold, also use a direct call and a deterministic assertion as in the [inventory example](../../examples/api/journey/inventory.yaml).

```yaml
- ai:
    mode: runtime
    instruction: Verify that the forest cover book is shown and the warehouse reports positive stock.
    tools:
      - call: inventory.lookup
        with: {sku: book}
```

Try the [complete project](../../examples/api/journey/runtime-lookup.yaml) with journey schema 1.11.0 or later. Review the [warehouse MCP server](../../examples/api/journey/warehouse.mjs), then start the library with `node examples/api/journey/server.mjs`. In another terminal, substitute your local vision model and endpoint.

The file [`runtime-lookup.yaml`](../../examples/api/journey/runtime-lookup.yaml):

<!-- file: examples/api/journey/runtime-lookup.yaml -->
```yaml
# Check a book cover against warehouse stock
# The stock scenario opens /forest. The runtime instruction names inventory.lookup
# and fixes its argument to the book SKU. The local warehouse server returns a
# quantity for that exact SKU.
version: 1
mcp:
  servers:
    warehouse:
      expectedVersion: "1.0.0"
      command: node
      args: [warehouse.mjs]
tools:
  inventory:
    mcp: warehouse
    timeoutMs: 10000
    functions:
      lookup:
        parameters: [sku]
        ai: true
browser: {name: chrome}
scenarios:
  stock:
    steps:
      - go: http://127.0.0.1:41417/forest
      - ai:
          mode: runtime
          instruction: Verify that the forest cover book is shown and the warehouse reports positive stock.
          tools:
            - call: inventory.lookup
              with: {sku: book}
```

```sh
miniperf plan examples/api/journey/runtime-lookup.yaml --explain
miniperf compile examples/api/journey/runtime-lookup.yaml --live --evaluate-runtime --trust-tools --runtime-provider local --runtime-model MODEL --runtime-endpoint http://127.0.0.1:8080/v1
miniperf run examples/api/journey/runtime-lookup.yaml --frozen --trust-tools --runtime-provider local --runtime-model MODEL --runtime-endpoint http://127.0.0.1:8080/v1
```

Both live evaluation and frozen execution invoke the tool. Use read-only methods with `ai: true` and literal, public JSON arguments. Omit `with` for a method without parameters. Each step visit can fetch up to four distinct methods in order. A wait reuses the same results. Missing grants, tool failures and unsafe results stop the decision. Required calls give the model no permission to change arguments or call the method again. Add a different method as a string to allow discretionary use. Free evaluation and managed runtime AI exclude project tools.

## Answer an ambiguous click during live compilation

Two buttons in [the editions example](../../examples/api/journey/choose.yaml) have the same accessible name. The library fixture gives each a distinct element ID. Start the fixture with `node examples/api/journey/server.mjs`, then run this command from another terminal at the repository root.

The file [`choose.yaml`](../../examples/api/journey/choose.yaml):

<!-- file: examples/api/journey/choose.yaml -->
```yaml
# Resolve two buttons with the same label
# The /choose fixture renders two Reserve buttons. The choose-edition ID lets a
# compiler focus on that instruction. The final assertion requires Hardcover.
version: 1
scenarios:
  editions:
    steps:
      - go: http://127.0.0.1:41417/choose
      - id: choose-edition
        ai: Click Reserve
      - assertText: {locators: [{by: css, value: output}, {by: css, value: "body output"}], expected: Hardcover}
```

```sh
miniperf compile examples/api/journey/choose.yaml --live --ask --step choose-edition
```

Choose the number next to `button #hardcover`. The current browser stays open while you decide. The compiler checks the question ID, page, matching controls and original element again before the click. An invalid reply, cancelled question or changed target stops compilation. Check for effects from earlier steps before starting a new session.

Complete the remaining steps offline and replay the reviewed lock.

```sh
miniperf compile examples/api/journey/choose.yaml
miniperf run examples/api/journey/choose.yaml --frozen --json
```

The live command and the explicit replay each perform one reservation in this fixture. The lock records the selected element ID and question. A frozen click requires the recorded ID, role and accessible name to match together. Use `--step` with `--live --ask` (or `--ask` with `--allow-generated`) to replace a previous answer.

### Connect an agent

Use [the SDK callback example](../../examples/api/journey/answer.mjs) to answer from a local policy. With the fixture still running, try `node examples/api/journey/answer.mjs examples/api/journey/choose.yaml`. The example accepts only the expected choice on the designated step.

For a child process, add `--json` to the live command. Read newline-delimited question objects from stderr. For each `question`, write a single JSON line to stdin containing `questionId` copied from its `id` and `optionId` copied from the approved option. Keep stdout separate for the final command result. Close stdin to cancel a pending question.

Questions are opt-in. The local handler sees element IDs and roles, which can contain application-specific information. Use trusted handlers and fixture data. The compiler requires two to ten eligible controls with distinct simple HTML IDs. Supply an explicit selector for other cases. This path handles ambiguous click names. It does not forward the question to the model.

## Check the example

Run [live.yaml](../../examples/api/journey/live.yaml) from the directory containing `examples/`. Start `node examples/api/journey/server.mjs` in another terminal first.

```sh
miniperf run examples/api/journey/live.yaml
```

[Intent YAML reference](https://miniperf.io/library/ref-intent.html)
