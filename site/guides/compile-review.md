# Review a live compilation
<!-- navigation {"short":"Review a live compilation","group":"ai"} -->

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

## Review decisions with the SDK

Use the read-only planning functions before approving a run. They expand reusable flows so two identical prompts in different steps have distinct paths.

- `planJourneyPreparation(file, { signal })` lists the translations that could need a compiler. Keep this output private because it includes the instructions.
- `planJourneyOwners(file, { signal })` lists the effective mode, its source, and any resolved rule or action for each step. An unresolved operation needs another review after compilation.
- `planJourneyLive(file, { signal })` bounds live decisions across users and iterations. Mutually exclusive branches contribute the larger cost. An unresolved Auto step has no live permission.

After compiling, pass `prepared: true` to the last two functions to verify the lock and review the resolved operations and live budget. For example, a compiled order check compares the current response to the approved rule on every visit. The lock contains no answer to the question. None of these planning calls grants permission to run, sends traffic to your target or invokes a provider.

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

### Check a model before sharing a project

Use `ai discover` to find an installed agent. Use `ai probe` to check one capability with generated data. The default preview stays offline. The `--send` flag authorizes inference, which can incur charges. The probe does not load a journey, open a page or run project tools. An installed agent uses its own credentials and service configuration. The turn limits below count MiniPerf requests to the adapter. An agent may make additional internal requests.

Replace MODEL with a model your local server serves. Inspect the preview before repeating the command with `--send`.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check vision --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check vision --json --send
```

| Check | Maximum turns | What earns a pass |
| --- | ---: | --- |
| `compile` | 1 | Return one click with the exact generated selector. The click is never executed. |
| `streaming` | 1 | Return the same click over a complete Chat Completions event stream. |
| `vision` | 2 | Distinguish two generated red and blue tiles in random order and return each decision with its observation ID. |
| `tools` | 2 | Ask the host for a synthetic selector and use the exact returned value. No MCP connection is required. |
| `runtime-tools` | 4 | Request a fresh reference color for each of two identical images. Pass one and fail the other based on the returned color. |
| `parallel` | 2 | Answer two simultaneous compile requests with their own selectors. A provider may queue them internally. |
| `auth` | 2 | Accept your credential. HTTP providers with a bound credential then receive a random invalid one. |
| `cancel` | 1 | Stop a request half a second after dispatch. |

For HTTP models, preview a streaming probe and then run it against your local server.

The file [`miniperf.yaml`](../../examples/api/journey/miniperf.yaml):

<!-- file: examples/api/journey/miniperf.yaml -->
```yaml
# Follow a book from API lookup to browser reservation
# The Reserve transaction imports lookup.yaml. Its bookId goes into catalog.link
# along with config.origin. The saved URL feeds go. The AI instruction specifies
# the #reserve selector.
version: 1
name: Reserve a book
config:
  origin: http://127.0.0.1:41417
headers:
  X-Reader: "reader-${user.id}"
tools:
  catalog: ./catalog.mjs
scenarios:
  reserve:
    browser: chrome
    steps:
      - transaction: Reserve
        steps:
          - use: ./lookup.yaml
          - call: catalog.link
            with:
              id: ${bookId}
              origin: ${config.origin}
            save: url
          - go: ${url}
          - id: reserve
            ai: "Click CSS #reserve"
          - assertText:
              locators: [{by: id, value: status}, {by: css, value: "output"}]
              expected: Reserved
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json --send
miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model MODEL --stream
miniperf compile miniperf.yaml
```

With a shared HTTP provider use `--stream`. With separate providers add `--compile-stream` or `--runtime-stream` to the corresponding settings. The SDK option is `stream: true` on the provider. MiniPerf collects the response until it receives both a successful stop and `[DONE]` before using any actions or tool requests. A truncated stream fails without a second request. Installed agents and free MaxoPerf evaluation use their own transports. Use `--progress` to follow the test itself.

An `auth` result with `credentialRequired: false` means the endpoint also accepted the invalid credential. A `cancel` result of `not_observed` means the reply arrived first, so cancellation is unverified. A passed cancel confirms that MiniPerf stopped waiting and closed the connection or ended the agent process tree. The provider may still finish and bill the request.

If a gateway expects the key in its own header, add `--api-key-header NAME` next to `--api-key-env`. MiniPerf sends the variable's value verbatim in that header and omits bearer authorization. Include any scheme prefix in the value. Separate roles use `--compile-api-key-header` and `--runtime-api-key-header`.

```sh
miniperf ai use byo --endpoint https://gateway.example.com/v1 --model MODEL \
  --api-key-env GATEWAY_KEY --api-key-header api-key
miniperf compile
```

To call the Anthropic Messages API directly, run `miniperf ai use anthropic --model MODEL`. MiniPerf sends the key in `x-api-key`. A gateway can use `--api-key-header` and `--endpoint` as above. Streaming is not available for this provider.

```sh
miniperf ai probe --provider anthropic --model MODEL --api-key-env ANTHROPIC_API_KEY --check compile --json
```

### Estimate requests and cost

Every probe result carries an `estimate` with its request limit, concurrency and reply size limit. `miniperf doctor` adds one for a project with runtime AI steps, based on the planned users, iterations and follow-up decisions. Compilation requests are extra, and a duration or unbounded loop has no request limit. MiniPerf ships no price list. Pass your own price per request to get an upper bound in USD.

```sh
miniperf ai use codex
miniperf doctor miniperf.yaml --cost-per-request 0.01
```

Installed agents run at most four processes at once. Doctor warns when a project has more concurrent users.

For an installed CLI, try `miniperf ai probe --provider codex --check compile`. For a compatible HTTPS gateway, use `--provider byo --endpoint URL --model MODEL --api-key-env MY_KEY`. Supply the variable name only. The output omits the credential, endpoint and raw reply. A failed check exits with code 1. An installed agent reports `unauthorized` or `rate_limited` when its failure output says so. Sign in again with the agent's own login command. Check the account and credential for `unauthorized`, capacity for `rate_limited` and the selected role for `unsupported_operation`. If `tools` or `runtime-tools` returns `invalid_response` and `toolCalled: false`, the model failed to request a usable host tool. Test a different model before relying on its tool use. The CLI never switches providers automatically.

For Codex, MiniPerf starts a fresh read-only session for each turn and asks the CLI to disable shell execution, file image lookup, web search, additional agents and goal updates. The visual evaluator attaches the masked image directly. Tool requests travel through MiniPerf so the same project grants apply during compilation and runtime. Use a trusted CLI installation. Your installed version controls which built-in tools are available.

For Claude Code, MiniPerf requests restricted mode, disables built-in tools and slash commands, and uses strict MCP configuration. With an API key the CLI runs in bare mode. Without one, the CLI handles sign-in. Visual requests use streaming JSON in both directions. MiniPerf accepts a single successful result and ignores intermediate assistant messages.

To check a configured adapter, review the probe before sending a request. Use `--send` only with authorization for provider usage.

```sh
miniperf ai probe --provider codex --check compile --json
miniperf ai probe --provider claude --check vision --json
```

Agents should inspect `status`, require `passed` for the intended capability and keep `preview` separate from success. A pass applies to that request and configuration. It cannot certify sustained throughput, the user's MCP service or the correctness of a real test. Get authorization for each paid or external check.

```js
import {probeJourneyProvider} from '@maxoperf/miniperf';

const config = {
  provider: 'local',
  endpoint: 'http://127.0.0.1:8080/v1',
  model: 'MODEL',
  signal: AbortSignal.timeout(30000)
};
const preview = await probeJourneyProvider(config, 'compile');
console.log(preview.data, preview.maxTurns);
if (process.env.ALLOW_PROBE === 'yes') {
  const result = await probeJourneyProvider(config, 'compile', true);
  if (result.status !== 'passed') throw Error(result.status);
}
```

### Evaluate a screenshot with Cursor or agy

Install a trusted version of `cursor-agent` or `agy` with Agent Client Protocol (ACP) v1 image support. Sign in through the installed CLI. Preview a vision probe for your chosen agent. These previews stay offline.

```sh
miniperf ai probe --provider cursor --check vision --json
miniperf ai probe --provider agy --check vision --json
```

**Review the agent’s configuration and retention policy before sending anything.** A local CLI may contact a remote service, retain sessions and incur charges. MiniPerf requests no external MCP servers in the ACP session and rejects native tool attempts. The installed program still runs with your account’s privileges and may load its own settings or integrations. Use a trusted profile and synthetic data.

For a live check, start `node examples/api/journey/server.mjs` in another terminal and install Chrome. Choose one pair below. The probe sends only generated test data. Continue to the browser run only if the probe reports `"status":"passed"`. The run opens the [reservation fixture](../../examples/api/journey/free-runtime.yaml), clicks Reserve, checks the text locally and sends the visual assertion, masked screenshot and observation metadata to the selected agent. Visible private content can survive masking.

**Cursor** uses `cursor-agent` on PATH. The probe can inherit `CURSOR_API_KEY`, while the separate runtime adapter needs an explicit binding to use that key. To check the same account, add `--api-key-env CURSOR_API_KEY` to the probe and `--runtime-api-key-env CURSOR_API_KEY` to the run, or unset that variable and use saved sign-in for both.

The file [`free-runtime.yaml`](../../examples/api/journey/free-runtime.yaml):

<!-- file: examples/api/journey/free-runtime.yaml -->
```yaml
# Compare a text assertion with a visual verdict
# After opening /record, the scenario clicks #reserve and checks the output text.
# The runtime assertion then asks whether Reserved is visible on the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
      - ai:
          action: assert
          mode: runtime
          instruction: Check that the library page visibly confirms the reservation with Reserved.
```

```sh
miniperf ai probe --provider cursor --check vision --json --send
miniperf run examples/api/journey/free-runtime.yaml --runtime-provider cursor --json
```

**Antigravity** uses `agy` on PATH and its own sign-in. Omit API key flags.

```sh
miniperf ai probe --provider agy --check vision --json --send
miniperf run examples/api/journey/free-runtime.yaml --runtime-provider agy --json
```

Start with the session default. To pin a model, use an exact ID advertised by the ACP session with `--model ID` on the probe and `--runtime-model ID` on the run. If the agent advertises no model IDs, omit both flags. MiniPerf checks image support before sending the prompt. If negotiation fails, check the installed CLI version, login and model selection. A successful text compile does not establish vision support. Neither agent accepts MiniPerf’s HTTP streaming flags.

For an automation client, preview with `probeJourneyProvider({provider: 'cursor', signal}, 'vision')`. After approval, pass `true` as the third argument and require `status === 'passed'` for that configuration. Repeat with `provider: 'agy'` if switching agents. A run sends page evidence separately from the synthetic probe.

### Select a step to compile

Use one selector at a time. Choose a single scenario with `--scenario` in a multi-scenario project. Select a leaf by unique ID, path or one-based ordinal. The ordinal counts all leaves, including non-AI steps in both branches. A step selection needs a current prefix. Use `--until` to rebuild prerequisites. Finish partial work with a full compile before frozen replay. Preview can use deterministic or cached actions and fails if inference is required.

## Compile against a live browser

There is one `miniperf compile`. You never choose a compiler, only whether compile may run your journey in a browser. Plain `compile` stays offline and sends no traffic. Add `--allow-generated` and compile opens a browser only for a browser AI line that is still unresolved after cached, pinned, native and runtime lines are handled. Add `--live` to force a browser pass for every selected scenario, one after another, with one browser each. Sharing the page is on by default, so `--allow-generated` is enough. `--no-share-page` turns it off and `--share-page` changes nothing. Automatic passes never open tunnels, so bind tunnels with `--live`.

Use a disposable test environment with synthetic data. **A browser pass executes steps.** It can issue requests, click buttons and change server state before a lock is written. A later failure preserves the previous lock but cannot reverse earlier actions. Inspect the target before you retry. Page content such as button names and field labels is untrusted and can steer a model toward another visible control on the same origin, so compile against a test environment, not production.

Start the [library server](../../examples/api/journey/server.mjs) as above. From the repository root, compile [the browser example](../../examples/api/journey/live.yaml) once and check the lock before running it.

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
  --share-page --allow-generated
```

- `--share-page` permits sending page evidence to the selected provider: the page URL origin and path (no query or fragment), button and link names with roles, form field labels with their CSS IDs, and heading selectors. Labels may contain personal data. It omits input values, password, hidden and file fields, heading text, raw HTML and screenshots, and it drops any entry that looks like a secret. Instructions, directives and results from explicitly granted AI tools are separate inputs.
- `--allow-generated` permits the compiler to act on actions a provider returns, including previously generated actions from a lock. Compile checks every returned action before it runs. Each selector must come from the page evidence or be written in your instruction or directives as a selector (a `#id`, a `.class`, or something containing `[`). Expected text must be quoted from your instruction. A line that asks to `Verify …` fails if the reply drops the check, and the error names the sentence. If the page replaces a clicked element before the reply arrives, compilation stops. Use an explicit locator when labels repeat.
- A line that needs several pages (for example a checkout) compiles in rounds of at most ten, with at most 40 actions in total. Each round is one provider call, so one such line costs several calls. If a line stops at a page that does not name its fields, add selectors to the instruction.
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

Pass `live: true` to force a browser pass, `live: false` for offline only, or omit it. Omitted, `compileJourney` runs a browser pass only when `allowGenerated` and `sharePage` are both true, no tunnels are bound, and a line needs page evidence. Pass `onWarning` to receive the fallback and unchecked-assertion notices.

### Page provider contract

A compiler's `compile(instruction, access, page, sequence)` receives `page` as `{url, targets, forms, headings, done}`. `url` is the origin and path, `targets` hold `{role, name}` for buttons and links, `forms` hold `{css, type, label}`, `headings` hold `{css}`, and `done` lists actions already executed (present only for multi-page lines). Endpoints, plugins and SDK compilers no longer answer `{"target": …}` and `page.textChecks` is gone. Reply with a plain action array: click a target with `{click: {role, name}}`, and use selectors from `forms` and `headings` or written in the instruction. A line with `done` is a round: end the array with exactly one `{continue: true}` or `{done: true}`. A plain array is still valid for a single-round line (an explicit `action` list, `ai.tools`, or a click verb). A provider that cannot resolve the line returns an empty array.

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

The live command and the explicit replay each perform one reservation in this fixture. The lock records the selected element ID and question. A frozen click requires the recorded ID, role and accessible name to match together. Use `--step` with `--live --ask` (or `--ask` with `--allow-generated --share-page`) to replace a previous answer.

### Connect an agent

Use [the SDK callback example](../../examples/api/journey/answer.mjs) to answer from a local policy. With the fixture still running, try `node examples/api/journey/answer.mjs examples/api/journey/choose.yaml`. The example accepts only the expected choice on the designated step.

For a child process, add `--json` to the live command. Read newline-delimited question objects from stderr. For each `question`, write a single JSON line to stdin containing `questionId` copied from its `id` and `optionId` copied from the approved option. Keep stdout separate for the final command result. Close stdin to cancel a pending question.

Questions are opt-in. The local handler sees element IDs and roles, which can contain application-specific information. Use trusted handlers and fixture data. The compiler requires two to ten eligible controls with distinct simple HTML IDs. Supply an explicit selector for other cases. This path handles ambiguous click names. It does not forward the question to the model.

## Check the example

Inspect the plan for [live.yaml](../../examples/api/journey/live.yaml) from the directory containing `examples/`. The preview reads the project without starting traffic.

```sh
miniperf plan examples/api/journey/live.yaml --explain
```

Inspect the execution plan for live.yaml.

[Intent YAML reference](https://miniperf.io/library/ref-intent.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
