# AI steps

Use an `ai` step to describe a browser action or a check. Compilation resolves instructions into actions for review. Runtime evaluation takes a fresh observation each time the step executes. A frozen test can contain both. Only its compiled actions stay fixed.

## Step syntax

This journey uses the library fixture served by `node examples/api/journey/server.mjs`. Compiling its first AI step needs an AI provider once. A frozen run then replays the action without a model. The second needs an image-capable evaluator on every run.

<!-- file: library.yaml -->
```yaml
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      # String shorthand uses the effective mode, auto by default.
      - id: reserve
        ai: 'Click button "Reserve book"'
      - assertText: {css: "#status", expected: Reserved}
      # Runtime defaults to a visual assertion.
      - id: cover
        ai:
          mode: runtime
          instruction: Check that the book cover shows a forest.
```

Save as `library.yaml`. Inspect the lock before running. The last command sends masked page evidence through a signed-in Codex CLI.

```sh
miniperf plan library.yaml --explain
miniperf compile library.yaml
miniperf run library.yaml --frozen --runtime-provider codex --json
```

Use camelCase or kebab-case for MiniPerf keys. Use one spelling per mapping. Keep user-defined names and literal values unchanged.

| Field inside `ai` | Type and default | Meaning |
| --- | --- | --- |
| `instruction` | Required nonblank string | `ai: Find the cart` is shorthand for `ai: {instruction: Find the cart}`. Keep the instruction even with pinned actions. |
| `mode` | Inherited, then `auto` | Chooses compilation or runtime evaluation. |
| `action` | String or ordered list | Defaults to `assert` only in runtime mode. Omit for unrestricted compilation. |
| `input` | String for runtime `type` | The runner resolves and fills the value locally. Keep input separate from the prompt. |
| `compiled` | One action mapping or list of 1–40 | Supplies reviewed browser actions in the source. |
| `directives` | List, empty by default | Inline text or a mapping containing only `file`. |
| `instructions` | Legacy list of file paths | Loads before directives at the same scope. Prefer `directives`. |
| `tools` | List, no grants by default | Exact tool names or required runtime lookup mappings. |
| `formInputs` | Mapping of CSS IDs to strings | Supplies exact public fixture values during generation. |
| `data` | Only `synthetic` | Authorizes the compiler to generate public form data. |

The enclosing step accepts `id`, `label`, `mode`, `save`, `hooks`, `directives`, and `instructions` beside `ai`. Put `save` on this step when a read returns a value. Give steps stable IDs for partial compilation and reporting.

## Mode and guidance resolution

The last explicit mode wins. From outermost to innermost, MiniPerf reads `workspace.ai.mode`, project `ai.mode`, scenario `ai.mode`, flow `mode`, flow call `mode`, step `mode`, then step `ai.mode`. Nested flows repeat the flow and call layers. An explicit `auto` overrides an inherited `runtime`.

Guidance accumulates in the same scope order. Put `directives` and `instructions` alongside the scope’s `ai` settings at workspace, project, and scenario level. MiniPerf resolves file references relative to the declaring file. Repeated CLI `--directive TEXT` entries come last, before the instruction. Review sources with `plan --explain`. Add `--show-guidance` only when raw text is safe to display.

| Effective mode | Resolution | Replay behavior |
| --- | --- | --- |
| `auto` | Use an inline pin, matching lock, or AI compile. | A plain unresolved visual instruction may compile to the single lock action `runtime: assert`. Check for `runtime (lock)` in the plan. |
| `compiled` | Use reviewed actions, matching lock, or AI compile. | No automatic deferral to visual evaluation. Use `--frozen` to require existing compiled results. |
| `compile-on-run` | Ask the AI provider again before each run. | Rejects frozen replay, and inline pins on a step that sets this mode itself. When a test, a flow or a `use` sets it, the pins of the steps inside are ignored. Review a lock and use `miniperf project freeze FILE --json` to preview a separate frozen copy. |
| `runtime` | Evaluate the current browser observation. | Inline alternatives remain validated but inactive. A live evaluator is still required with `--frozen`. |

Automatic visual deferral requires `auto` mode with no pinned action, explicit action, input, tools, form data, or save destination. Use explicit runtime mode when the test must inspect pixels. The lock marker belongs in generated output. In source, write `mode: runtime`.

## Generated actions

The `allow` block limits what a generated step may do, such as its number of calls.

Every plain English instruction needs an AI provider the first time it compiles, even a simple one such as `Click #reserve`. Set one with `miniperf ai use`. A lock replays it without a provider. Explicit actions need none. A list in `action` enforces exact order, length, and repeated kinds. A scalar `assert` constrains generated output to text assertions. Use a list to require a specific mutation.

```yaml
# One instruction must produce precisely three actions.
- id: openCart
  ai:
    instruction: Click #cart and check that h1 says Cart and #count says 1
    action: [click, assertText, assertText]
```

| Generated kind | Accepted action payload |
| --- | --- |
| `go` | HTTP or HTTPS URL explicitly present as a separate token in the instruction. No credentials, query, or fragment. |
| `click` | Single selector or ordered `locators`. |
| `type` | `css` or `locators` with `value`. The value must occur in the instruction unless authorized by a form option. |
| `assertText` | `css` or `locators` with nonempty `expected`. The intent list also accepts `assert-text`. |
| `wait` | Single selector, or `css` with both `condition` and `timeout`. |
| `press` | `css` and `key`. |

Single selectors use one of `css`, `role` plus `name`, `label`, `testId`, or `text`. A `locators` list has 1–100 ordered `{by, value}` pairs using `id`, `name`, `css`, `xpath`, or `linktext`. Alternatives identify the same element. A failed assertion on the matched element does not advance to another locator.

Timed waits accept `visible`, `notvisible`, `present`, `notpresent`, or `clickable`. Supply a positive integer of up to five digits followed by `ms` or `s`. Native waits default to visible and 30s. Generated timeouts other than `30s` must appear in the instruction. Generated variable references must also appear verbatim there. Most generated text fields accept 1–8,192 characters.

A compiled ordered intent has 1–40 entries and excludes `input` and `compiled`. Runtime also accepts an explicit ordered list of bounded operations; review each operation and its arguments before granting it. Runtime operation metadata is generated, not author-supplied. A provider cannot emit arbitrary tools, JavaScript, or HTTP steps in its generated action list.

## Reviewed actions in YAML

```yaml
# The parent ID and child IDs identify the individual actions.
- id: reserve
  ai:
    instruction: Reserve the book and verify the status
    compiled:
      - id: submit
        click: {role: button, name: Reserve book}
      - id: verify
        assertText:
          locators: [{by: id, value: status}, {by: css, value: output}]
          expected: Reserved
# A read has one child and a destination on the parent.
- ai:
    instruction: Read the current reservation status
    compiled: {storeText: {css: "#status"}}
  save: reservation
```

| Scalar intent | Reviewed actions | Constraints |
| --- | --- | --- |
| `act` | `go`, `click`, `press`, `wait` | A multi-action `act` may include typing and assertions. Reads stay separate. |
| `type` | `type` | Explicit type intent requires matching `input` and typed value. With inferred intent the pinned value suffices. |
| `read` | `storeText`, `storeValue` | Exactly one action and a parent `save`. |
| `assert` | `assertText`, `assertValue`, `assertTitle`, `assertPageContains` | Title uses `expected`. Page checks accept `text`, optional `match` (`contains` or `regex`), `ignoreCase`, and `negate`. |

Omit the scalar intent to infer the reviewed actions. Child IDs are optional, unique within the list, start with a letter, and contain up to 64 letters, digits, underscores, or hyphens. Reviewed waits and key presses also accept ordered locators. Named page elements supply locators for clicks, reads, typing, text/value checks, waits, and presses. The test owns the action and its values.

An `upload` action takes one `file` or a list of `files`, and a `dialog` action may answer a prompt: `dialog: {mode: accept, prompt: Ada}`. Only an author writes these two; the AI never generates them. A sentence that acts under `mode: runtime` also needs `action: act`.

## Form generation

Use one form option for non-live generation. Both exclude runtime mode, inline pins, `input`, and tools. Omit `action`, choose `act`, or supply a sequence containing `type`. Values enter compiler context and the saved lock. Use only public fixtures.

```yaml
# Quote CSS IDs so YAML does not treat them as comments.
- ai:
    instruction: Fill the reader details
    formInputs: {"#name": Sam, "#city": Boston}
    action: [type, type]
# Alternatively, delegate generation of fictional values.
- ai:
    instruction: Fill the public delivery form
    data: synthetic
```

| Option | Validation |
| --- | --- |
| `formInputs` | 1–40 distinct simple CSS IDs starting with a letter after `#`. Each literal string is 1–8,192 characters. Every pair must be typed exactly once. An ordered intent needs one type action per pair. |
| `data: synthetic` | At least one type action, once per simple ID. Nonblank values up to 256 characters, fewer than 12 digits. Mock payment fields use `DEMO-1234` format, `MM/YY`, and `000`. |

Credential-like fields, variable references, and unsafe literals are rejected. Inspect generated values before replay.

## Runtime actions and evidence

Navigate to a trusted HTTP or HTTPS page first. Keep the combined instruction and inherited guidance within 2,000 characters. Browser operations execute locally in the runner. The model selects a visible target by observation reference.

| `action` | Result |
| --- | --- |
| `assert` (default) | Evaluate the current screen. A negative verdict fails the assertion. Uncertainty is an operational failure. |
| `act` | Click an eligible visible target. Link and form checks restrict destination and window. Review application-side effects. |
| `type` | Fill an eligible editable element with the required string `input`. The model picks the field. The runner supplies the value. |
| `read` | Read trimmed text, an input or textarea value, or selected option text. Supply `save` to reuse it. |

```yaml
# Keep the fixture value separate from the model instruction.
- ai:
    mode: runtime
    action: type
    instruction: Find the reader name field
    input: "${env.READER}"
- ai:
    mode: runtime
    action: read
    instruction: Find the reservation status
  save: status
```

| Boundary | Limit or behavior |
| --- | --- |
| Decision budget | Up to 3 decisions per step visit and 30 shared across a local run. A wait or scroll consumes a decision. A decision can involve multiple provider turns. |
| Timing | 20 seconds per runtime step. A requested wait is 1–3,000 ms. Non-assertion actions can scroll up or down by at most one viewport, up to 2,048 px. |
| Evidence | Protocol v2 sends an observation ID, mode, viewport, up to 96 element summaries, and a masked PNG up to 2 MiB. The viewport must be unzoomed and at most 2,048 px per dimension. |
| Masking | Up to 128 mask elements. Inputs, textareas, selects, editable content, frames, objects, embeds, `[aria-hidden=true]`, and `[data-runtime-ai-redact]` receive masks. Visible labels, names, and other pixels may expose private data. |
| Freshness | The driver compares observations, pixels, targets, and destinations before acting or accepting a verdict. A stale target fails the step. Verify the application state before retrying an uncertain click or fill. |
| Receipts | `--progress` reports decisions on stderr. Run artifacts include `<runId>.ai.ldjson` when receipts exist, with step identity, outcome, reason, decision count, and timing. |

`plan --explain` estimates initial decisions across users, iterations, and browsers. Peak demand counts one decision per HTTP assertion and up to three per visual step. Dynamic loops may produce unknown estimates. Plan again after compilation to include deferred visual assertions.

## CLI commands and permissions

| Command or flag | Behavior |
| --- | --- |
| `plan FILE --explain` | Inspect flow expansion, mode source, active or inactive pins, guidance, and runtime estimates offline. |
| `compile FILE --preview` | Resolve offline without writing a lock or contacting providers and tools. Unresolved instructions can fail. |
| `compile FILE` | Publish reviewed candidates to the sibling `NAME.lock.yaml`. Inspect generated actions, destinations, selectors, data, and provenance. A matching source, dependency set, and preceding action chain allow reuse. |
| `--step ID`, `--until ID`, `--changed` | Choose one. Recompile a selected AI leaf, compile through a selected step, or compile changed steps. Use one scenario for a step or endpoint. Select by ID, expanded path, or ordinal. Refresh stale prerequisites with `--until`. |
| `compile FILE --live` | Force a browser pass: execute every selected scenario once, one after another, with one browser each. This can change the target application. Excludes preview, frozen mode, hooks, recordings, uploads, screenshots, and frame switches. Without `--live`, a question on an HTTP plan that no rule in the lock answers makes the whole visit once (one question on a terminal that names the visit, or `--allow-generated`), and compile opens a browser only for a line that needs the page, after one question on a terminal or with `--allow-generated`. A line takes at most 10 rounds and 40 actions. |
| `--ask`, `--suggest-pages` | In a browser pass, resolve ambiguous clicks via stdin (`--ask`), or request page-map suggestions (`--suggest-pages`, which needs `--live --json`). |
| `--no-share-page` | Send nothing of your site to the compile provider. Sharing is on by default and `--share-page` changes nothing. See [how AI reads your page and acts](../guides/compilation.md#how-ai-reads-your-page-and-acts). |
| `--evaluate-runtime` | In a browser pass, authorize runtime evidence sharing and operations. Requires a runtime evaluator. Ordinary compilation leaves these decisions for replay. |
| `run FILE --frozen` | Check required locks and replay without recompilation. Stale or missing required entries fail. Runtime steps still evaluate. |
| `--allow-generated` | Permit execution of generated actions without frozen replay, including cached provider output. Without this permission a non-frozen run stops for review when it encounters generated actions. |
| `--trust-tools` | Broad local permission for reviewed tools, hooks, scripts, browser paths, connections, and recording. Review declarations before granting access. Frozen mode grants no tool permission. |
| `--scenario NAME`, `--browsers LIST`, `--profile NAME` | Narrow the scenario, select a comma-separated browser matrix, or choose a configuration profile. Keep selections consistent between review and replay. |
| `--json`, `--progress`, `--output DIR` | Use structured stdout, separate progress on stderr, or choose a run artifact directory. |

## Provider selection and environment

Use either a shared provider or phase-specific providers. Each set of options requires its own provider name. Keep keys out of YAML and command arguments. Supply the name of an environment variable that holds the key.

For a local phase with no explicit provider settings, the first available source wins. MiniPerf tries the environment, the saved `miniperf ai use` default, then a supported agent on PATH when detection is enabled. A phase-specific environment variable overrides the shared value. Set a provider name to enable the environment settings. A provider name in a flag, the environment or a saved default may be a kind or an AI profile saved with [`miniperf ai use`](cli.md); any flag for the phase replaces the other sources. Managed assignments use the reviewed settings and never expand an AI profile.

| Value | Shared | Compile | Runtime |
| --- | --- | --- | --- |
| Provider name | `MINIPERF_AI_PROVIDER` | `MINIPERF_COMPILE_PROVIDER` | `MINIPERF_RUNTIME_PROVIDER` |
| Model ID | `MINIPERF_AI_MODEL` | `MINIPERF_COMPILE_MODEL` | `MINIPERF_RUNTIME_MODEL` |
| API base URL | `MINIPERF_AI_ENDPOINT` | `MINIPERF_COMPILE_ENDPOINT` | `MINIPERF_RUNTIME_ENDPOINT` |
| Name of the key variable | `MINIPERF_AI_API_KEY_ENV` | `MINIPERF_COMPILE_API_KEY_ENV` | `MINIPERF_RUNTIME_API_KEY_ENV` |

| Setting | Shared | Compiler | Evaluator |
| --- | --- | --- | --- |
| Adapter | `--provider` | `--compile-provider` | `--runtime-provider` |
| Model ID | `--model` | `--compile-model` | `--runtime-model` |
| API base | `--endpoint` | `--compile-endpoint` | `--runtime-endpoint` |
| Key variable | `--api-key-env` | `--compile-api-key-env` | `--runtime-api-key-env` |
| HTTP event stream | `--stream` | `--compile-stream` | `--runtime-stream` |

| Provider | Compile and evaluate capability | Credentials and limits |
| --- | --- | --- |
| `codex` | Installed `codex` CLI, image attachment for vision | Saved login or `CODEX_API_KEY` |
| `claude` | Installed `claude` CLI, streamed image input | Saved login or `ANTHROPIC_API_KEY`. Key mode uses `--bare`. |
| `cursor` | Installed `cursor-agent`, ACP image support required for vision | Saved login or `CURSOR_API_KEY` |
| `agy` | Installed Antigravity CLI, ACP image support required for vision | Saved CLI login only. No explicit API key. |
| `local` | OpenAI-compatible loopback HTTP or HTTPS endpoint and explicit model | JSON Schema output. Bind a key if required. |
| `byo` | OpenAI-compatible HTTPS endpoint and explicit model | JSON object output. Bind a bearer key if required. |
| `openai` | Defaults to `https://api.openai.com/v1`. Requires a model. | Bind an API key explicitly. Select a model supporting the requested structured output and images. |
| `maxoperf` | Accountless evaluation only via `--runtime-provider maxoperf` | Subject to service admission, remaining allowance, and reset time. No key, model override, streaming, or runtime tools. Up to 256 distinct action/instruction pairs. |

Use `miniperf plan project.yaml --check-free --json` to compare local demand with the current MaxoPerf allowance. Check `freeRuntime.code` first. The check sends no project and reserves nothing; [the allowance rules](guide-free-runtime.html#use-maxoperf-runtime-ai-without-an-account) are in one place. Ordinary planning stays offline.

### Provider isolation and cancellation

For [separate compilation and runtime models](../../site/guides/choose-provider.md#choose-separate-models-for-compilation-and-runtime), create one SDK adapter per role with `createJourneyProvider`. Each keeps its original settings. Share an abort signal to stop both roles together. After cancellation, check for provider charges and completed tool calls before retrying.

Installed agents use a temporary working directory and a limited environment. They may contact a remote service. Phase-specific adapters pass keys only through explicit bindings. Shared adapters and probes can inherit the named CLI key. Unset those keys before probing a saved login. Check the CLI account and billing mode separately. Agent adapters accept optional model selection and reject endpoint and streaming overrides. At most four installed agent processes run concurrently per MiniPerf process.

HTTP adapters append `/chat/completions` when needed. URLs exclude credentials, query strings, and fragments. Redirects fail. Streaming requires a complete event stream and never falls back to a second request. The ordinary provider adapter limits JSON input data to 64 KiB before image attachment and replies to 128 KiB. The two requests that compile a question with what the visit saw take up to about 170 KiB. A provider plugin keeps its own 64 KiB budget. Its default inference deadline is 60 seconds, subject to the shorter runtime step deadline.

`miniperf ai discover --json` checks installation. Probe the actual model separately. Probes default to preview. Add `--send` only after reviewing cost and data transfer. Available checks are `compile`, `vision`, `tools`, `runtime-tools`, `parallel`, and `streaming`. A text probe cannot establish image support.

<!-- file: test.yaml -->
```yaml
version: 1
execution: [{executor: http, scenario: catalog}]
scenarios:
  catalog:
    steps:
      - GET https://example.org/items and expect 200
```

```sh
miniperf ai probe --provider claude --check compile --json
miniperf ai probe --provider codex --check vision --json
miniperf compile test.yaml --compile-provider claude --compile-api-key-env ANTHROPIC_API_KEY
# Review test.lock.yaml before executing.
miniperf run test.yaml --frozen --runtime-provider codex --env READER --json
```

Repeat `--env NAME` for public `${env.NAME}` values and `--secret NAME` for private `${secret.NAME}` bindings. These are test inputs, separate from provider authentication. Avoid credentials in instructions, directives, tool data, visible pages, and locks. Runtime input resolves locally. Keep runtime prompt text static for managed execution.

## Tool permissions and managed boundaries

The compiler and evaluator receive only advertised project methods. Declare each method under `tools.<namespace>.functions.<method>` with `ai: true`, grant the exact name in the step, then authorize trusted local execution with `--trust-tools`. An agent’s personal MCP configuration does not automatically grant the test those methods.

```yaml
# Keep warehouse.mjs from examples/api/journey beside this project.
version: 1
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs], expectedVersion: "1.0.0"}
tools:
  inventory:
    mcp: warehouse
    functions:
      lookup: {parameters: [sku], ai: true}
scenarios:
  stock:
    steps:
      # Supply the URL of your own inventory fixture with --env STOCK_PAGE.
      - go: "${env.STOCK_PAGE}"
      - ai:
          mode: runtime
          instruction: Check that the displayed stock matches the warehouse count
          tools:
            - call: inventory.lookup
              with: {sku: book}
```

| Form | When the tool runs |
| --- | --- |
| `tools: [inventory.lookup]` | Optional model request during compilation or runtime. Up to 64 advertised names and four distinct model-requested calls per inference. Duplicate requests are refused. |
| `tools: [{call: inventory.lookup, with: {sku: book}}]` | Required runtime lookup before evaluation. Up to four distinct required methods with literal arguments. Results are reused across follow-up observations during the visit. |
| `instruction: 'Call inventory.lookup with {"sku":"book"}'` | With exactly `tools: [inventory.lookup]`, schedules a source-authorized call for execution. Supply a JSON object with the declared scalar arguments. Offline compilation records the call without executing it. |

AI tool arguments are limited to 8 KiB and results to 16 KiB. Review even read-only results before permitting disclosure. Failed calls may already have taken effect. Inspect the destination before trying again.

Managed runtime AI uses an approved broker, static instructions, allowed actions, reviewed origins, a decision limit, and evidence-sharing consent. Managed runtime excludes project AI tools and workspace secret bindings. A tunnel binding does not grant AI access to its origin. Local executable paths, CLI logins, and model keys stay local. Check the server and worker capabilities before registering a managed revision.

## HTTP intent and cost estimates

For a native HTTP export, use a literal method, URL and expected status. MiniPerf accepts GET, POST, PUT and DELETE. Exclude credentials, query strings and fragments from the instruction. A question marked `mode: runtime` remains a response check. Keep URLs out of runtime questions so they pass disclosure checks.

```yaml
version: 1
execution:
  - {executor: http, scenario: books, concurrency: 2, iterations: 3}
scenarios:
  books:
    steps:
      # One compile call fixes the request before any load starts.
      - GET https://example.org/books and expect 200
      # Each response needs its own evaluation during execution.
      - mode: runtime
        ai: Is the catalog available?
```

Save as `books.yaml`. Run `miniperf plan books.yaml --executor k6 --json` or call `journey_compile` with `{"path":"books.yaml","executor":"k6"}`. Both calculate the following offline.

| Field | Count | Meaning |
| --- | ---: | --- |
| `compileCalls` | 1 | One call per request intent during compilation. Omitted for deterministic requests. |
| `requests` | 6 | Two users each send one request three times. |
| `runtimeCalls` | 6 | Up to six decisions across the responses. |

To use the SDK, pass the expanded YAML to `previewApiIntent`. It returns the expected YAML and the compile call count. For provider verification, use `materializeApiIntent` with an approved provider, then review the resulting HTTP steps. The [native API guide](guide-native-api.html) covers all four executors, shared flows and runtime budgets.

## HTTP journey assertions

With `executor: http`, place `mode: runtime` and a short `ai` question on a step immediately following a request. Consecutive questions reuse the response. A new step list starts without evidence. For [AI flow control](journey.md#ai-flow-control), ask with `if.ai`, `switch.ai` or `decide.ai`. These use a [version 3 decision](../../docs/api-runtime.md#return-a-typed-decision). For a runtime assertion the SDK calls `runtimeProvider.decideApi(instruction, evidence, signal)` and expects a version 2 assertion with the same observation ID. The [bookstore walkthrough](guide-native-api.html) runs the same YAML directly and through four load engines.

## Freeze the HTTP driver for local and managed runs

Set `driver` on the single HTTP execution to keep the engine selection with the test. Choose `k6`, `jmeter`, `locust` or `gatling`. Use fixed concurrency and iterations. Each user consumes one decision per runtime assertion per iteration, up to 30 decisions for the whole run.

<!-- file: books.yaml -->
```yaml
# Save as books.yaml. Use the local bookstore from the native API guide.
version: 1
execution:
  - executor: http
    driver: k6        # Run the requests through the installed engine.
    scenario: books
    concurrency: 1
    iterations: 1
scenarios:
  books:
    steps:
      - request:      # Check the direct response before any evaluation.
          url: http://127.0.0.1:8787/?item=atlas
          status: 200
          followRedirects: false
      - mode: runtime
        ai: Is this book available for immediate delivery?
```

Compile locally and check the anonymous allowance before sharing any response. Start the [bookstore](guide-native-api.html) first. Review the target, the generated code permission and the disclosure below before running.

```sh
miniperf compile books.yaml
miniperf plan books.yaml --check-free --json
miniperf run books.yaml --frozen --allow-generated --runtime-provider maxoperf
```

A successful run records one HTTP request and a separate AI receipt. A managed worker needs its own approved AI binding and a target it can reach. Use `--executor` on an unpinned project for a separate, editable script export.

## Free runtime for native API assertions

Use the [native API guide’s `api.yaml` and local bookstore](guide-native-api.html). Each of the six requests has one runtime assertion. Choose `k6`, `jmeter`, `locust` or `gatling` and keep that choice for both commands.

<!-- file: api.yaml -->
```yaml
version: 1
execution:
  - executor: http
    scenario: books
    concurrency: 2
    iterations: 3
scenarios:
  books:
    steps:
      - id: lookup
        request:
          followRedirects: false
          url: 'http://127.0.0.1:8787/?item=atlas'
          status: 200
      - id: available
        mode: runtime
        ai: Is this book available for immediate delivery?
```

```sh
miniperf plan api.yaml --executor k6 --check-free --json
```

Require `freeRuntime.code` to be `available` and at least six free decisions. Set `--runtime-budget` to cover the full `runtimeCalls` count. See the [allowance and budget rules](guide-free-runtime.html#check-http-responses-with-the-same-free-allowance).

Approve the target and data sharing before running. The evaluator receives the instruction, response status and redacted body. Use only public data. The load engine runs locally without launching a fleet. Omit API keys, model overrides and AI tools.

```sh
miniperf run api.yaml --executor k6 --allow-generated \
  --runtime-provider maxoperf --runtime-budget 6 --json
```

Add `--runtime-endpoint ORIGIN` to both commands to replace `https://app.maxoperf.com` with a trusted HTTPS or loopback HTTP origin. SDK callers pass `{signal, allowGenerated: true, freeRuntime: {origin, maxCalls: 6}}` to `runNativeApi(yaml, 'k6', options)`.

## Compiler scope and locks

The compiler turns plain-language lines into frozen, reviewable actions and records them in the project lock (`<project>.lock.yaml`, public schema `schemas/journey-lock-v1.schema.json`). The same lock is read by local runs and by managed runs of the same project revision.

### Choose what to compile

| Goal | Command |
| --- | --- |
| Everything | `miniperf compile project.yaml` |
| One scenario by name | `miniperf compile project.yaml --scenario checkout` |
| Only lines whose inputs changed | `miniperf compile project.yaml --changed` |
| Up to a line, or one line | `miniperf compile project.yaml --scenario checkout --until 3` or `--step 3` |
| Replay without any provider call | `miniperf compile project.yaml --frozen` |

A repeat compile of an unchanged scope makes no provider call. A scenario name that does not exist is rejected with `No matching execution` and nothing is written. `--step` and `--until` need one scenario.

### Choose how a line runs

The most specific level wins, as [Mode and guidance resolution](#mode-and-guidance-resolution) describes. `miniperf plan project.yaml --explain` prints the winning mode and its source for every line. A compile that fails never becomes runtime spend: the run stops with the compile error and the runtime provider is not called.

A lock does not depend on the engine that replays it. `test/journey-compile-engines.test.mjs` replays one compiled lock with its indicator waits in Chromium, Firefox and WebKit, and checks that a wait which never completes fails the run before the next click. Choose the engine with `browser.name`.

A compile with a browser pass never guesses between identical controls: it fails and writes no lock. A lost or rejected provider behaves the same way. A draft compiled with `--until` cannot run with `--frozen`.

#### Hosted defaults

A MaxoPerf test exports its default AI mode as the project `ai.mode` and each scenario's default as the scenario `ai.mode`: hosted `compiled`, `runtime` and `onrun` become `compiled`, `runtime` and `compile-on-run`, and `auto` is never written. `plan --explain` then reports `scenario` or `project` as the mode source, exactly as it does for a hand-written project. Importing a project's `ai.mode` back into a hosted test is not yet mapped.

### Compare, activate and roll back

Review is available to agents as `compilation_compare` and `compilation_activate`, and to code as `compareJourneyCompilation` and `activateJourneyCompilation`. Compare lists the changed steps without revealing provider replies. Activation needs the revision from the comparison, writes a backup of the current project to a new `.json` file first, then replaces the lock. Compare against that backup and activate it again to roll back; the earlier lock bytes are restored.

### Developer example

```js
import {compileJourney,compareJourneyCompilation,activateJourneyCompilation} from '@maxoperf/miniperf';
await compileJourney('shop.yaml',{scenario:'checkout',compileProvider});
const review=await compareJourneyCompilation('shop.yaml','saved.json');
await activateJourneyCompilation('shop.yaml','saved.json',{revision:review.revision,backup:'before.json'});
```

Runnable proof: `node --test test/journey-compile-scope.test.mjs`.

## Bound what a step may spend: `ai_fallback` and `heal`

A pinned browser step replays its saved locator. When it cannot, MiniPerf walks a fallback chain. Two keys bound that chain on an `ai` block or on one step:

- `ai_fallback: false` forbids model calls when the pinned step cannot replay. The step fails instead.
- `heal: forbidden` forbids repairing the pin. `heal: {max_attempts, confidence, review_diff}` bounds an attempt count, a minimum confidence and whether the repair waits for review. An `assert` step accepts only `forbidden`. MiniPerf first looks for the element for the whole `timeout` of the step. The model then has up to 20 seconds of its own for each attempt, so a repaired step can take longer than its `timeout`.
- `mode: frozen` replays pins and never spends AI. `miniperf run --frozen` applies it to the whole run. A frozen step still tries every pinned locator alternative, but it never reaches the model, even when `ai_fallback: true` is set. When all of them fail, the step fails with `missing actionable target (frozen)`, which names the step.

Each heal is written as a receipt row in the run's AI log. Inspect the effective policy of a project, or the heals of a retained run, without running a test: `miniperf inspect policy PROJECT.yaml` and `miniperf inspect heal RUN_DIR`, with `--json` for scripts. The MCP tools `inspect_policy` and `inspect_heal` return the same rows.

## Diagnostics

| Message | Meaning | Fix |
| --- | --- | --- |
| `Invalid compilation lock or unsafe action` | The lock was edited or holds an action the safety check refuses | Restore a reviewed version or remove the lock and recompile |
| `frozen compilation lock missing` or `dependency drift` | `--frozen` found no lock, or a source, flow or data input changed | Recompile the project |
| `Partial selectors cannot be used with frozen compilation` | `--step` or `--until` with `--frozen` | Compile first, then replay the whole scenario |
| `missing actionable target (frozen)` | A step with `mode: frozen` (or a `--frozen` run) found none of its pinned locators and never calls the model | Repair the locator and recompile, or remove `mode: frozen` |
| `Incompatible compilation lock version` | The lock was written by another compiler version | Recompile |
| `No matching execution` | The scenario name is not in the project | Check `miniperf plan project.yaml` |
| `Activation revision mismatch` | The project changed after the comparison | Compare again |
| `Dependencies changed during compilation` | A source file changed while compiling | Review and recompile |
| `compile provider failed (unauthorized)` | The provider rejected the credential | Check the API key |
| `compile provider failed (unreachable)` | No connection to the provider | Check the endpoint and the network |
| `compile provider failed (rate_limited)` or `(unavailable)` | The provider refused or failed the request | Compile again later |

## Shared compiler pieces

`@maxoperf/miniperf/compiler` exports the editor line parser (`parseAiStepLines`, `linesToText`, `normalizeLinesText`, `sourceLineDepths`, `depthSequenceError`) and the directive catalog (`AI_DIRECTIVES`). It loads no filesystem, process or network module, so a browser or a server can use it.

```js
import {parseAiStepLines, AI_DIRECTIVES} from '@maxoperf/miniperf/compiler';

const lines = parseAiStepLines('1: If the banner shows: click Accept\n2: pay now');
```

`miniperf project import-ai` reads the same grammar (`AI_LINES_CONTRACT` 2, shared with the hosted editor): lines before the first `# Heading` belong to a transaction named `Main`; an indent counts only under a line that ends with a colon (two spaces or one tab per level, an odd indent rounds down); the hosted editor flattens a stray indent to its level, while `import-ai` refuses it with `Indent only under a block` so a reviewed draft never hides the mistake; `If cond: step`, `Repeat N times: step` and `Otherwise: step` expand to a header and a child. Drafts written before contract 2 had no `Main` block; re-import to get it. `import-ai` additionally checks blocks, native conditions and sensitive instructions. The catalog is editor vocabulary: `project import-ai` refuses the examples for `clearCookies`, `typeSecret`, `storeCookie`, `storeStorage` and `setCookie` (exported as `HOSTED_ONLY_DIRECTIVES`, and the hosted editor pins the same list) and the guard stays that way: a compiled instruction can only produce `go`, `click`, `wait`, `type`, a text check or a key press, so a draft with a cookie or storage instruction could not compile. For a secret, write `Type ${secret.NAME} into the password field` (see [journeys](../../docs/journeys.md)). For cookies and storage, write the YAML steps yourself, for example `- {clearCookies: true}`, `- setCookie: {cookie: session_id, value: abc}` or `- storeCookie: session_id`. Page capture and the compile step itself are not part of this subpath. To compile lines on a page, see [Compile lines on a server](#compile-lines-on-a-server).

## Compile lines on a server

`@maxoperf/miniperf/compiler/server` turns sentences into steps in memory, on a page that your program has already opened. It is the compiler of `miniperf compile --live` behind one function, so a line gives the same steps in both. It runs in Node and needs no project folder of yours: it writes a private folder in the system temporary folder (mode 0700) and deletes it on every way out, also after an error or a cancel. No secret or data value is written to it.

```js
import {chromium} from 'playwright-core';
import {compileLines} from '@maxoperf/miniperf/compiler/server';

const browser = await chromium.launch();
const page = await browser.newPage();
const {lines} = await compileLines({
  lines: [
    {lineId: 'a', text: 'Go to https://example.com/'},
    {lineId: 'b', text: 'Clear the cookies'},
  ],
  page,
  runtime: {allowed: false},
  provider: {compile: async () => { throw Error('these two lines need no provider'); }},
  secrets: [], references: [], flows: [], pages: {},
  onEvent: event => console.log(event.lineId, event.type),
  signal: AbortSignal.timeout(60_000),
});
console.log(JSON.stringify(lines.map(line => [line.lineId, line.status, line.steps])));
await browser.close();
```

The output is `[["a","compiled",[{"go":"https://example.com/"}]],["b","compiled",[{"clearCookies":true}]]]`. Lines that need the page or a decision (`Click Sign in`) call `provider`: pass the provider of the compiler (`createJourneyProvider` from `@maxoperf/miniperf`, or your own object with the same `compile` method).

### Input of compileLines

| Field | Meaning |
| --- | --- |
| `lines` | `{lineId, text, depth?, mode?, guidance?, pin?, skip?}`. `depth` nests a line under a block header. `mode` is `auto`, `compiled`, `compile-on-run` or `runtime`. A `runtime` line is not compiled: it comes back as `runtime` with its saved steps from `base` (none if it has none), or `failed` with `runtime.reason` when `runtime.allowed` is false. |
| `page` | An open Playwright page, or a `PageSession` (see below). The page is used and never closed. |
| `base`, `applied` | `base` holds saved steps of earlier lines. A line in `base` is reused without the provider and without a comparison with its sentence. It runs on the page again, unless its id is in `applied`, which lists lines that already ran on this page. Its rows are any rows a steps file accepts, one or more per line, also blocks (`if`, `repeat`, `for-each`) with rows inside. They come back unchanged as `reused`. The destination of a `go`, `openWindow` or `request` row must be in `origins`, in the sentence of the line, or the value of a `config`, `tunnel` or `vs` reference. A saved row that fails on the page fails its line with its own error. An entry may carry `keep: true`: with `onRun` it is never tried again from its sentence, and its line fails. |
| `onRun` | `true` at the start of a run. A saved step that failed on the page is then compiled once more from its sentence, by the provider. The new steps are not tried again, and a line that fails again stays failed. |
| `only`, `upTo` | Compile one line, or every line up to and including one. Lines before it need their steps in `base` or an id in `applied`. A line may be inside a block, and `upTo` may end inside one; the depth rules hold for the whole text. A line that uses a variable (`@name` or `${name}`) that only a later line sets is refused before anything runs: it fails with `reason: "refused"` and an error that names the line, the variable and the line that sets it. Compile through that line, or put its steps in `base`. |
| `answers` | A question id and the choice (its id, its label, or free text). |
| `secrets` | `{name, value}`. A line reaches one by name (`Type the password using the secret CODE`). The value is typed on the page and hidden from the provider, events, errors and results. |
| `references` | `{kind, name, value?, masked?}` for `secret`, `config`, `tunnel`, `vs`, `data`, `env` and `variable`. `config` and `vs` values are used while compiling and the step keeps the name (`${config.NAME}`, `${vs.NAME}`). `env` is a value that the platform fills in at run time (`${env.NAME}`) and `variable` is a variable that an earlier script forwarded (`${name}`): the caller gives the value by name, and both need `value`. The values of `secret`, `data` and `env` are always hidden. `masked: true` hides the value of any other kind the same way: it is typed on the page and never reaches the provider, the events, the results or the errors. |
| `files` | `{name, path}`: files a line may upload by the name it writes. A copy lives in the private folder for the length of the call. |
| `flows`, `pages` | Flows that a `Use` line calls, and page maps by name, as in a project. A flow can have a `description`, which helps to [recognise a sentence that means it](#sentences-that-mean-a-saved-flow). |
| `busyTimeout` | How long to wait, in milliseconds, for a busy notice (`aria-busy="true"` or a progress bar) that a line brought up and that is still there when the next action is due. When it ends, the line gets a `wait` step for it. Default 30000. 0 does not wait. A notice that does not end in time is left, and the compile goes on. |
| `origins` | Origins the page may visit, beside the ones the lines name and the one the page is on. A frame on another origin is read only when its origin is here. The entry `"*"` lets links lead to any `http` or `https` address, so a click that opens a window or tab and the lines after it work; a secret is still typed only on a named origin. |
| `directive`, `notes` | Guidance for the whole test, and from the project, a flow or the run. |
| `budget` | `{tokens?, calls?}`. Over it, the line fails with `reason: "budget"`. `tokens` needs a provider with a `tokens()` method. |
| `beforeStep` | Optional check, awaited before each step that runs on the page and before each provider call. If it rejects, nothing else runs and the call ends with that error. Use it to stop a compile when a right or a quota is gone. |
| `signal` | Cancel. The call ends within two seconds, also during a provider call. |

### Output of compileLines

`compileLines` returns `{lines, usage, engineVersion}`, and `stored` when the lines stored values. Each line has `status` (`compiled`, `reused`, `runtime`, `question`, `failed` or `skipped`) and `steps`, which are rows of a MiniPerf file. `onEvent` reports `started`, `activity` and `finished` for each line, with its result.

- **Why a line failed**: a failed line has `error` for people and `reason` for programs, one of the words below. A failed line without a `reason` failed for another cause; read its `error`.

  | `reason` | Meaning |
  | --- | --- |
  | `timeout` | A time limit of the page ran out (a wait, or an element that did not become ready). |
  | `not-found` | No element, option or target matches. |
  | `ambiguous` | Several elements match. Nothing was clicked or typed. A sentence that names equal buttons (`Click Add to basket`) comes back as a `question` with the buttons as choices. |
  | `assertion` | A check found something other than it expected. |
  | `refused` | A rule of the compile forbids the line: an origin that was not named, a secret or a tool that was not allowed, a `runtime` line that is not allowed or that a run cannot import, or a line that uses a variable that only a later line sets. |
  | `budget` | The `budget` of the caller is used up. |
  | `provider` | The provider of the AI failed. |
  | `runtime-page` | The line needs a page that the compile does not have: a line of mode `runtime` before it acts (`kind: "act"` or `"type"`) and does not run in a compile. A line that goes to a web address (`Go to https://...`, at the top level) brings the page back, and lines that need no page (a wait, a saved `go`) are not refused. The lines after it are compiled. |

  A sentence that the compiler never accepts (it holds a password, or is no plain instruction) fails its own line with `refused`. The lines before it are compiled.

  With `onRun`, a saved step that failed is tried once more from its sentence unless the reason is `budget`, `refused`, `provider` or `runtime-page`.
- **A line of mode `runtime`** comes back with `kind`: `assert` when the run checks something, `act` when it acts (a click), or `read` and `type`. It is read by the code that imports the line for a run.
- **A control that appears late**: before a line that names a control (`Click the Action button`) is compiled, the compile waits for a visible control with one of its words, for at most 4 seconds for the page to load and 10 seconds for the control. The lines that name no control, or name it through a variable, do not wait.
- **Guidance** of a line (`guidance: ["use the second product"]`) always reaches the provider. A click that needs no AI (one button with that name) is kept only for a line without guidance of its own.
- **Values read from cookies, storage and scripts** (`Remember the cookie sid as @c`, a saved `storeStorage` or `storeEval` row, the variables that a script writes) are hidden from then on in what the provider sees of the page, in the events, in the results and in the errors.

- **A question** ends the call at its line. The line has `question: {id, text, choices}`. Send the same call again with `answers: {[id]: choice}`, `applied` for the lines that ran, and their steps in `base`. Nothing waits in memory. A click that the sentence does not name (two buttons called Buy) and a line that changes data without naming how come back this way.
- **A data column** in a sentence (`Type ${email} into the user field`, or `${data.users.email}`) becomes the reference `${data.users.email}` in the step. Give `references: [{kind: 'data', name: 'users.email', value}]` with the value of the first row. The page gets the value. The provider, the steps, the events, the errors and the private folder only see the name.
- **A page script** that the provider writes (a block such as `Add every product to the cart:` with its steps indented under it) comes back as `compiled` with `needsReview: true` and is never run during the call. Lines after it are not compiled, because they would see a page without its effect. To approve, review the steps and send the line back in `base`, without `applied`: a line in `base` runs on the page, and the lines after it follow. Until then a later line sees the page as it was before the script.
- **A page map** in `pages`: when a click of a line uses an element of a map (same selector, or the same role and name), the line has `pageElements: ["shop.signin"]`. Bind the element in your project to keep it up to date.
- **Frames**: a line may use an element in a frame, a frame inside a frame, and a frame on another origin that is in `origins`. The steps enter the frames one by one (`switchFrame` with a selector inside the frame around it) and leave with `switchFrame: default`.
- **Windows and tabs**: the compile stays on the page you give it. A click that opens a tab compiles, the tab stays open in the context of the caller, and a line that follows still sees the first page. To continue on the new tab, give that tab as `page` in the next call, with `applied` for the lines that ran. A provider cannot switch or open windows during a compile. Frames and the open tab are state of the call: after a restart only `applied` and the page are left, and the variables that you kept from `stored`.
- **A branch that does not run** (the other side of an `If` whose condition is false, a repeat with zero rounds): its lines keep their saved steps, or are compiled against the page as it is and not run, and carry `notRun: true`. A line there that cannot be compiled is `skipped` with an `error` that starts with `not verified`, and the compile goes on. A provider that must act on the page to look is not asked for these lines.
- **An `If` or `While` that the AI decides** (`If Does the page contain Order 7?:`) is decided in the call on the page as the lines before it left it. The provider turns the question into a rule with `compilePredicate` or, when that answers `needs-runtime` or is missing, decides it on the page with `decideControl(question, evidence)`, which answers `{schemaVersion: 3, kind: 'decision', observationId: evidence.observationId, value: true}`.
- **A page without JavaScript** (a context created with `javaScriptEnabled: false`) compiles go, click, type, select and checks on a static page. The compile does not wait for page timers there.
- **Cookies and storage** (`Clear the cookies`, `Set cookie N to V`, `Remember the cookie N as @v`, `Remember localStorage K as @v`) compile without the provider.

### Values that lines stored

A line in `applied` is not run again, so a later call does not know what it stored. `stored` holds those values: `{kind: "variable", name, value, masked}`, one entry per name. To go on in a later call, for example after a saved line with `keep: true` failed or after a question:

1. Keep the `stored` array in memory. Pass its entries in `references` of the next call as they are, together with your own references. Replace your own `variable` of the same name.
2. Do not copy an entry or send it through JSON. The `value` of a masked entry is not enumerable: `JSON.stringify`, `console.log`, spreading and `structuredClone` leave it out, so a saved or logged result never holds it. Read it as `entry.value` only if you must, and never save it.
3. When `stored` is lost, for example after a restart, run the lines that store the values again.

A value is masked when it is, or holds, a secret, a data value or another masked value, such as one that a step read from a cookie or from storage.

### Sentences that mean a saved flow

A sentence can ask for what a saved flow already does, without naming it. MiniPerf then asks before it uses the flow. The AI never decides that alone. With this flow in `flows/Login.yaml`:

```yaml
description: Sign in to the shop with a user name
parameters:
  user: string
steps:
  - type: {css: '#user', value: '${user}'}
  - click: {role: button, name: Sign in}
```

the line `Log in as Ann` asks `Use the flow "Login" with user Ann?`.

- **On your machine**, `miniperf compile` asks on a terminal. `use` stops the compile and shows the sentence to write in place of yours, `Use Login with user=Ann`. MiniPerf does not edit your file. `no` compiles the sentence. Without a terminal, or with `--allow-generated`, nothing is asked and the sentence is compiled.
- **In `compileLines`** the line comes back as a `question` with `kind: 'flow'`. A choice with `use` names the flow, with the arguments in `with`. Answer with its id, or send the line back as that `Use` line. `no` compiles the sentence.

When two flows fit, both are offered. Only a value that the sentence itself says is passed. A secret or a variable is never filled in this way. A project without flows costs no extra AI call. Otherwise it is one call for all sentences that are not compiled yet, with the names, descriptions and parameter names of the flows.

### Questions and sentences that need no AI

- A sentence that already is an expression is compiled as written: `Assert in JavaScript that document.title === "Shop"` and `use JavaScript to remember document.title as @name`.
- `Type the password into the password field` names no secret. `compileLines` asks which of the given `secrets` it is. It is never guessed.

### A page that answers by messages

Give `page` a `PageSession` when the page is not a Playwright page, for example the Chrome of a customer behind an extension. It has four methods that take and return JSON text, each ending within 10 seconds (a step within its own timeout): `snapshot()`, `execute(step, {timeoutMs})`, `count(locators, frame?)` and `findText(text)`. Every answer is checked for shape and size (2 MB at most) and a late answer is dropped. A lost page, a wrong shape and a late answer end the line with a clear error. A page behind a slow connection can ask for more time with `limits: {callMs, stepExtraMs}`: the time for one read, and what a step may take beyond its own timeout, both in milliseconds.

The snapshot carries `url`, `title`, `truncated` and up to 500 `elements`: `role`, `visible`, `text`, `element` (`tag`, `attributes`, `accessibleName`, `textContent`, `locators`, `options`) and `frame`. Controls come first. Visible text outside controls (a paragraph, a table cell, a message) follows as elements with `role: 'text'`, so that `Verify "Order 7 is ready" is shown` works. A `select` lists the labels of its `options`, up to 100. `frame` is the list of selectors from the top page down to the frame of the element, each inside the one around it, and `frames` lists every frame with its url and that list. `locators` are in the order a live compile tries them, CSS first by `#id` and `name`, then role and name, then the rest (Playwright CSS, so `p:text-is("Order 7 is ready")` works). The attribute `value` of a field never leaves the page, whatever the snapshot says.

When the AI asks for a picture, the call is `snapshot({screenshot: true})`. Answer with `screenshot`: what the window shows, as PNG or JPEG in base64. The whole answer may have 2 MB, so prefer JPEG for a large or sharp screen. **Your code has to cover all fields and every secret on the page before it takes the picture**, because MiniPerf cannot do that over messages. Leave `screenshot` out when there is no picture. The AI is then told that none is available, and the compile goes on.

What works over messages: every kind of line that needs controls, text, options of a list or frames (same steps as on a page), questions, references, flows, cookies, `applied`, `base`, `only` and `upTo`, cancel and budget. What does not, and the compile goes on without it: the DOM of the page (a provider that asks gets "not available"), the messages of the browser (`dialog` answers), a click on one of several equal buttons by element id inside a frame. What is refused with a clear error: page scripts (a block is returned for review and never run), file uploads, hooks, header rules, requests, controls and loops that need the page. `pageElements` is not reported.

Over a Playwright page the compile also reads the page itself, so these limits do not apply there.
