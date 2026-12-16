# Run a native journey

Use Node.js 22.12 or later and Google Chrome. The [library project](../examples/journey/miniperf.yaml) exercises one HTTP request, a reusable flow, a local function and a browser session. Its explicit instruction compiles without a model, API key or account.

Install once with npm. The same package includes the SDK.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
```

For one command, use `npx @maxoperf/miniperf plan miniperf.yaml`. For JavaScript imports install `@maxoperf/miniperf` locally. The `miniperf sdk` commands and `@maxoperf/miniperf/sdk` import require version 0.1.1 or later.

The examples below use paths relative to the repository root unless a section specifies another directory. Start the library fixture in one terminal.

```sh
node examples/journey/server.mjs
```

Open another terminal at the repository root. Read [the local tool](../examples/journey/catalog.mjs) before allowing it to run with `--trust-tools`.

```sh
miniperf plan examples/journey/miniperf.yaml
miniperf compile examples/journey/miniperf.yaml
miniperf run examples/journey/miniperf.yaml --frozen --trust-tools --json
```

Stop the fixture with Ctrl+C. The run prints a JSON summary with one completed iteration and the directory containing the measured LDJSON samples. Use `--plain` to stream individual outcomes. For a different project, give the YAML file as the first argument after the command.

## Choose a YAML key spelling

Native MiniPerf journeys accept camelCase and kebab-case for multiword directives. Use camelCase in new projects. Keep the existing spelling when editing a file. These two examples describe the same schedule and checks.

```yaml
execution:
  - {scenario: catalog, rampUp: 2s, holdFor: 10s, arrivalRate: 5}
scenarios:
  catalog:
    steps:
      - go: https://example.org
      - assertText: {locators: [{by: id, value: title}, {by: css, value: h1}], expected: Example Domain}
```

```yaml
execution:
  - {scenario: catalog, ramp-up: 2s, hold-for: 10s, arrival-rate: 5}
scenarios:
  catalog:
    steps:
      - go: https://example.org
      - assert-text: {locators: [{by: id, value: title}, {by: css, value: h1}], expected: Example Domain}
```

You can mix styles across different settings. Writing both `holdFor` and `hold-for` on the same execution is an error, even with identical values. To repeat an action, add another list item. The same rule applies in shared flows, compiled steps, hook names, browser options like `baseURL` / `base-url` and tool settings like `timeoutMs` / `timeout-ms`.

A name you supply stays literal. For example, `headers: {arrival-rate: "5"}` sends the original header name. Scenario names, variables, JSON bodies, MCP arguments and enum values keep their spelling. Use exact source keys in edit paths. After changing a file, recompile before frozen replay. Third-party configuration and legacy executor files follow their own grammars.

## Instructions that mention sensitive fields

MiniPerf checks each AI instruction together with its directives, exactly as a compile provider or runtime evaluator would receive them. If that text mentions a password, passphrase, passcode, PIN, OTP, token, secret, credential, API key, private key, access key, cookie, session ID or authorization, every sentence must use one of these forms. Anything else fails before MiniPerf contacts a provider.

`Bearer` and `Basic` trigger the same rule only when they read as an authorization scheme. That means they sit within two words of `auth`, `authentication`, `authorization` or `header`, or come before a credential-shaped token. Such a token is a secret reference, a JWT, at least 24 characters long, at least six characters with a digit, `_`, `+`, `/` or `=`, or has two or more lowercase-to-uppercase changes. Steps such as `Click the Basic plan` or `Select Basic shipping` keep free wording.

The sentence forms apply to instructions and directives. Literal values in `ai.formInputs`, synthetic form data and [flow arguments](#write-the-input) are data, so ordinary text such as `Cookie jar`, `Company secretary`, `Secretary: Jane` or `plan=Basic plan` is fine. MiniPerf rejects these literal credentials in all of them:

- A key that contains a sensitive term, followed by `=`, `:` or `is` and a value. Examples are `access_token=`, `DB_PASSWORD=`, `"password":`, `X-Api-Key:`, `sid=` and `my password is`.
- `Bearer` followed by any word, or `Basic` used as an authorization scheme.
- Private key headers and `AKIA`, `gh*_` and `sk-` keys.
- URL user information, queries and fragments, including `//user@host`, `?key=value`, `#key=value` and `/path#fragment`. A bare `#id` stays a selector.

Typed values also reject sensitive target IDs.

| Form | Example |
| --- | --- |
| Type a named secret | `Type ${secret.PASSWORD} into the password field` (also `enter`, and `in`) |
| Fill with a named secret | `Fill #password with ${secret.PASSWORD}` |
| Click | `Click #signin`, `Click css .primary`, `Click button "Sign in"`, `Click link "Reset password"`, `Click "Forgot password"`, `Click the "Forgot password" button`, `Click the password reset link`, `Click Submit` |
| Check text | `Assert text "Password updated"`, `Verify that the text "Saved" is visible` |
| Wait | `Wait for #token-list to be visible within 10s` |
| Navigate | `Open https://example.test/account` (also `Visit`, `Go to`, `Navigate to`) |

- A field is `#id`, `.class`, `css #id`, or up to four words followed by `field` or `input`. The words contain only letters and hyphens. Use a selector for a label that contains words such as `verify`, `type` or `click`.
- A quoted click label (`Click "Label"`, `Click button "Label"`, `Click link "Label"`, `Click the "Label" button` or `link`) may contain any text, including sensitive words, because it names a click target and is never typed. A secret reference inside the quotes, or any value after the closing quote, is rejected. Escape an inner quote as `\"`.
- A click label without quotes is a single word, or up to four words followed by `button`, `link`, `field` or `input`.
- Every typed value must be `${secret.NAME}`, including a username in the same instruction. Quotes around the reference are optional.
- Join sentences with a space, a new line, `.`, `,`, `;`, `and` or `then`. Directives follow the same rules, so remove general advice such as `Prefer accessible names` from these steps.
- Quoted labels and text are sent to the provider as written. Never put a credential in them.

To fix a rejected step, split it into supported sentences or write explicit YAML actions such as `type`, which need no model. Instructions that mention none of these terms keep their free wording.

## Import indented AI instructions

Start with [the library instructions](../examples/journey/reserve.txt). The first visit clicks by CSS. The second uses the button name. Start `node examples/journey/server.mjs` in one terminal. From the checkout root in a second terminal, create a new draft and check the plan.

```sh
miniperf project import-ai examples/journey/reserve.txt --output reserve.yaml --json
miniperf plan reserve.yaml
```

Open `reserve.yaml` and review the target, modes and loop count. The importer creates scenario `main` without browsing, reading dependencies or contacting a model. An existing output file stays untouched. Expect three action steps across both branches. Compile and replay the reviewed example with Chrome.

```sh
miniperf compile reserve.yaml
miniperf run reserve.yaml --frozen --json
```

One completed iteration includes two visits. Stop the fixture with Ctrl+C. Keep the draft and `reserve.lock.yaml` together if you want to replay them.

### Write the input

Use a regular UTF-8 file up to 1 MiB. Keep credentials outside the file. The draft preserves authored text, including any sensitive values you enter.

- Start a transaction with `# Name`. Line numbers such as `1.`, `2)` and `Step 3:` are optional. Indent with two spaces or one tab per level, up to four levels.
- Put a child below `Repeat 2 times:`, or on the same line after a space. Pair `If loop.first:` with an optional `Otherwise:` or `Else:` at the same depth. Use a native boolean expression. Rewrite free-form conditions like “if the banner is visible” before importing. A misplaced child fails with a source line number.
- Prefix a `Use` line with `@onrun` to compile the flow on every run. Other lines do not accept it.
- Prefix an action with `@compiled` or `@runtime`. Runtime instructions beginning with Assert, Check or Verify become assertions. Click, Select, Tap and Scroll become runtime actions. Write runtime reads and typed input directly in YAML. Check provider permissions before executing a runtime draft.
- A line ending in a colon with indented lines below it opens a JavaScript block, unless it is an `If`, `Otherwise`, `Else` or `Repeat N times` header. This includes `JavaScript:`, `For each row:`, `While the Next button is enabled:` and `Add every product to the cart:`, as in the MaxoPerf console. The header and its indented lines become one instruction with `action: [scriptEval]`. Body lines take no modes or pins. See [compile a JavaScript block](#compile-a-javascript-block).
- Use `Use Login with PASSWORD=secret:READER` for a named flow. Place the matching file under `flows/` beside the generated YAML before planning. The import does not fetch a workspace library.
- Flow arguments reject [literal credentials](#instructions-that-mention-sensitive-fields). `${secret.NAME}`, alone or after `Bearer` or `Basic`, is allowed. The argument name counts as context, so `auth="Basic value"` fails. Sensitive argument names need `secret:NAME`. A flow name cannot contain `=` or `:`, so write arguments after `with`.

### Compile a JavaScript block

Use a script when a rule needs logic that native steps cannot express. Only a step that asks for `action: [scriptEval]` can receive generated JavaScript. Any other instruction rejects a script from the provider.

```yaml
- ai:
    instruction: |-
      JavaScript block:
      For each row:
        Click its Add button
    action: [scriptEval]
```

The compiler writes one `scriptEval` with literal source and a `vars` mapping, using **journey-lock 1.3.0**. The script can read or write only journey variables that the instruction names. It cannot use AI tools or runtime mode. Read the code in the lock before you run it. Running it requires `--trust-tools`. `compile --live` rejects these blocks because it would run code that nobody has reviewed, so compile such a journey without `--live`. If other steps need the live pass, replace the block with the `scriptEval` step you reviewed. A replay with `--frozen` uses the reviewed code without a provider. The MaxoPerf managed runner rejects projects that require the browser script permission.

### Fixed pauses

Instructions such as `Wait 5 seconds`, `Pause 1.5 seconds`, `Please wait for two seconds.` or `Sleep 1 minute` compile to `pauseFor` without a provider. Other wording that says wait, pause or sleep and states the time goes to the compile provider, which may return one pause of that length. A provider cannot add a pause nobody asked for or change a stated timeout. To wait for an element, describe its state, for example `Wait up to 45 seconds for the results`.

### Map source lines in an editor

```js
import { importAIInstructions } from '@maxoperf/miniperf';

const { yaml, lines } = importAIInstructions('Repeat 2 times: Click #reserve');
console.log(lines.map(item => item.line)); // [1, 1]
```

The SDK returns YAML in memory. The CLI writes YAML to a new file and returns only the line map with `--json`. A block and an inline action can share a line number. Transaction headings and Else separators have no independent step ID. IDs use the text and occurrence number, so renumbering or inserting unrelated lines preserves them. Review identical lines if you insert a duplicate. This imports plain text. Existing MaxoPerf pins, compilation answers, line IDs and manual edits require separate migration.

### Import structured editor rows

When you have the original editor rows, pass one scenario at a time to `importAIEditorLines`. Run [the editor example](../examples/journey/editor.mjs) with `node examples/journey/editor.mjs`. It maps the third input row to its YAML position without starting a browser. The example is an editor fragment. Add navigation before running any browser actions.

```js
import { importAIEditorLines } from '@maxoperf/miniperf';

const draft = importAIEditorLines([{
  lineId: 'pick',
  text: 'Click Reserve',
  executionMode: 'compiled',
  guidance: ['Use the catalog'],
  pin: [{ by: 'id', value: 'reserve' }],
}]);
console.log(draft.lines); // [{ line: 1, id: 'pick' }]
```

Supply one expanded row per header or action. Put the transaction name, nesting depth and execution mode in `transaction`, `depth` and `executionMode`. Use unique IDs with up to 64 letters, digits, underscores or hyphens. An `executionMode` of `onrun` is accepted on `Use` rows only, and `auto` keeps the flow or project default. The output scenario is named `main`. Keep your scenario ID and source revision alongside the draft. The `lines` array maps one-based input positions to YAML step IDs. The `separators` array maps each Else or Otherwise row to the ID of its parent If. Save both maps before editing.

Guidance becomes step directives. A reviewed pin on a Click instruction becomes a compiled action and takes precedence over the text. In runtime mode that action stays inactive. Inspect the locators and mode before compiling. Other pins, skipped rows, resets, open flow edits, saved answers and unknown metadata stop the import. Keep the original revision for those cases. An imported draft has no compilation history or reviewed lock.

## Run a project by filename

The CLI recognizes a local YAML or JSON file with a top-level `version: 1` and `steps` in a named scenario. Put the file first, followed by any run options. These two forms use the same runner. Choose one to avoid sending traffic twice.

```sh
miniperf miniperf.yaml --frozen --json
miniperf run miniperf.yaml --frozen --json
```

Use the explicit `run` command for unversioned journeys. A numeric `steps` in a workload's execution settings still describes load pacing. Existing workload files support composition, aliases and `-o` overrides. Supply one native project at a time and use its profiles, variables and flow files. Mixing a versioned journey into a workload configuration fails before execution.

Local runs read `MINIPERF_FROZEN=1` to require `--frozen`. A flag on the command line overrides the variable. For AI settings see [Set your AI provider once](#set-your-ai-provider-once).

## Pause one scenario locally

Run `miniperf run project.yaml` in an interactive terminal. Choose a journey with multiple iterations or a duration so there is time to pause it. Press **c** to open controls, then **t** to select the execution row. Check the actor, scenario and revision before confirming.

| Key | What happens after you press **y** |
| --- | --- |
| **p** | Pause new iterations. Requests in progress finish. |
| **r** | Resume admissions within the original time limit. |
| **s** | Drain this row and permanently stop its admissions. Other rows continue. |

Press **n** to discard the preview or **Esc** to close the panel. Wait for the applied receipt and current state. Pausing never extends the test duration. If two rows share a scenario name, select by actor ID. Plain output and JSON runs support the [local control socket](journey-internals.md#pause-resume-and-drain).

## Start your own project

From the checkout root, with the fixture running, try an isolated API check. The starter writes a new file without contacting the target. It refuses to overwrite an existing project.

```sh
miniperf init --type api --url http://127.0.0.1:41417/record --output smoke.yaml
miniperf plan smoke.yaml
miniperf run smoke.yaml
```

Choose `--type browser` to start with a navigation. Open the YAML and add assertions before using it as a regression test.

Use a step's `label` to choose its display name. Otherwise MiniPerf uses its `id`, then its position in the expanded journey. For example, `Step 2.then.1` and `Step 2.else.1` report the first action in each branch of the second step separately. A loop at position three reports the first action as `Step 3.1` on every iteration. Give important steps stable IDs so comparisons remain meaningful after reordering the file.

In an interactive terminal, `run` opens the live dashboard. Use the arrow keys to select a scenario, `t` to switch between transactions, steps and requests, `f` to filter by outcome and `w` to change the time window. Press `a` to explain the current selection, `?` for searchable help or `q` then `y` to stop. The dashboard closes automatically on completion. Use `--json` for agents and CI.


## What happened

[Follow the compiler, execution engine and result writer](journey-internals.md) for a source-level walkthrough.

1. The loader expanded [lookup.yaml](../examples/journey/lookup.yaml) inside the Reserve transaction. The request extracts the first book ID into the current user's iteration.
2. The [catalog function](../examples/journey/catalog.mjs) receives that ID and the configured origin. Its return value becomes the variable `url`. Only enable `--trust-tools` for projects whose executable tools, MCP servers and browser settings you trust. Local modules run with the privileges of the CLI process.
3. The browser opened the returned address. The fixture requires an X-Reader header on both the API and browser requests. Browser overrides apply to the first navigated origin.
4. The compiler translated `"Click CSS #reserve"` into a click in `miniperf.lock.yaml`. Quote instructions with a space before a hash sign so YAML preserves the selector.
5. The final assertion checked the live DOM. Change the expected text and recompile to observe a failure. Running a changed AI journey against its old lock with `--frozen` rejects the stale plan.

## Agent workflow

In a directory containing `miniperf.yaml`, use `miniperf plan --json` to inspect counts without starting a browser. Compile in the project directory and review the resolved actions and lock diff before running. For ambiguous text, select a provider explicitly. For example, with a compatible inference server already running locally, provide its actual model name in place of MODEL.

```sh
miniperf compile --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL
```

A schema-valid model reply can contain extra actions. Review each target and effect. The CLI requires frozen replay for provider-generated actions unless you explicitly opt into immediate execution with `--allow-generated`. Runtime AI steps still require a provider at execution time. HTTP assertions send the status and masked body. Visual checks send browser evidence. Supply only the required environment bindings with repeated `--secret NAME` and `--env NAME`. Use `--api-key-env NAME` for a provider credential.

Runtime AI runs for every user and iteration, so it slows a load test and adds provider load. When `plan` or a local `run` (journeys and native `--executor` runs) sees runtime AI steps with more than 10 users, it prints one warning on standard error and leaves `--json` output on standard output unchanged. Managed assignments are not warned. Move the check to a compiled step: write it as a normal sentence (`ai: "..."`) or an explicit assert or request, run `miniperf compile`, then replay with `--frozen`. Set `MINIPERF_RUNTIME_AI_WARN_USERS` to change the threshold of 10.

This development path supports local iteration and duration plans. Distributed control, full live-page compiler coverage, hosted guest inference, and deployed project synchronization still require separate qualification. The existing config-file CLI remains available for external script workloads.

## Start from a browser

Run these commands from `examples/journey` with the fixture running. In the new browser, click Reserve and press Enter in your terminal. Choose a fresh output filename each time.

```sh
miniperf record http://127.0.0.1:41417/record --private --output recorded.yaml
miniperf plan recorded.yaml
```

Recording captures the initial URL, clicks, right clicks, text, Enter, selections, sliders, drag and drop, pointer drags, file picks, `confirm` and `prompt` answers, new tabs and downloads, including open shadow roots and nested same-origin frames. Shadow targets are saved as `host >> target` selectors. Manual address changes in a tab the page opened are outside the recording. A double click, or two quick clicks on one element, is saved as `doubleClick`. A right click is saved as `contextClick`, a drop as `drag`, plain text typed into editable content as `editContent`, and a slider or color value as `type`.

- A pointer drag, as on a sortable list, custom slider or canvas, is saved as `drag` with `sourcePosition` and `targetPosition`. Replay moves in a straight line between the two points. A curved stroke on a canvas or SVG is saved with `points`, each relative to that surface, and replayed through every one. A list that reorders while you drag can replay differently. Check the result.
- A picked file is saved as `upload` with a `${secret.UPLOAD_FILE_1}` reference, because the browser hides local paths. Store the path with `miniperf secret set UPLOAD_FILE_1` before replay.
- Several options picked in a list are saved as `select` with a list `value`.
- Answer `confirm` and `prompt` in the browser window. The answer is saved as a `dialog` step ahead of the action that raised it.
- A new tab is saved as `switchWindow`, a tab you close as `closeWindow`.

Editable content is saved as plain lines, replayed with Shift+Enter between them. An Enter that the page takes for itself, as to send a message, is saved as `press`. A native drag that ends without a drop is saved as `drag` to the last element it moved over. A file picker on an input that is not on the page is saved as `upload` with `chooser: true`, which clicks the element and answers the picker it opens. A named key, such as an arrow or Escape, or a Control, Alt or Meta shortcut that the page takes is saved as `press` with that key, and so is a modified Enter, and an Escape that closes a modal dialog or popover. Formatted text in editable content, and a native drag cancelled over a drop target, cannot be recorded. Selecting text is ignored. The terminal reports one of these as soon as it happens, and saving fails. A press that moves more than a few pixels counts as a drag, so start again if your hand slipped. Add those steps to the saved project by hand. Sensitive fields use named secret bindings. Use `--private` to replace all typed values. Review the URL, selectors and selections for private data before sharing. Pick the browser to record in with `--browser NAME`, or point at a binary with `--executable PATH`.

To try a frame, repeat the example with `/frames` in place of `/record`. Type a sample name in **Reader**, click **Reserve book** inside the frame, then click **Finish** outside it. Check the saved steps for `switchFrame` with `css: "#library"` before typing and `switchFrame: default` before Finish. If you interact inside a closed shadow root or a cross-origin frame, saving fails.

To record one cross-origin frame, such as a payment form, name its origin. MiniPerf saves it as `browser.frameOrigin` and refuses every other child origin.

```sh
miniperf record https://shop.example.com --frame-origin https://pay.example.com --output checkout.yaml
```

Replay types into that frame only while the frame has exactly this origin and every frame or page above it has this origin or the origin of the first `go`. Start the recording at the final URL, after redirects. Private inputs in same-origin frames cannot share a recording with the bound origin.

A click that starts a download is saved as `download` with a `file` name.

When you type a password or use `--private` inside a frame, the recording keeps the named secret reference and adds `browser.frameOrigin` to the scenario. The example uses `http://127.0.0.1:41417`. You can also write `frame-origin`. Use one spelling and a canonical HTTP or HTTPS origin without a trailing slash. The scheme, host and effective port must match, even on localhost. A different port requires reviewing the new destination and recording again. Keep each recording’s private frame inputs on one origin.

Use a MiniPerf reader supporting **journey-project 1.18.0** or later. Older readers reject this browser option before replay. Keep the guard in place. Earlier recordings and manual projects without it retain their existing behavior. Re-record older frame inputs before replaying with secrets. The guard covers child frame text fields. Check the trusted page, form destinations, selections and top-level inputs separately.

## Diagnose and compile incrementally

If another compile updates the same scenario lock while you work, MiniPerf stops before dispatching further live steps or accepting an outdated provider answer. Review the newer lock and recompile if needed. Already dispatched actions cannot be undone. Changes to other scenarios can still merge.

The CLI and SDK stage all selected scenarios before replacing the lock file. If inference fails, a dependency changes during inference or another compile supersedes the proposed actions, the failed batch publishes no edits. A provider or tool may already have performed work. Check its effects before retrying.

Run these commands from `examples/journey` to target the `reserve` step in the library project.

```sh
miniperf doctor --json
miniperf ai discover --json
miniperf compile --preview --step reserve
miniperf compile --until reserve
miniperf compile --changed
miniperf compile --frozen
```

For automation, validate the final `--json` object against the [offline schema catalog](schemas.md). Use `journey-plan` for `plan` (including `--explain`) and `journey-compile` for `compile` (including `--preview` and `--changed`). With `--executor`, both commands return `journey-native-summary`. These summaries include `schemaVersion: "1.0.0"`. Older builds omitted this field. Allow extra fields when reading summaries. With `--correlate`, use `journey-correlation-plan` or `journey-correlation-compile`. Both saved formats retain numeric `version: 1`.

Add `--progress` to see which instructions compile locally, reuse a cached action, call a provider or defer to runtime. With `--progress --json`, stderr carries one JSON event per decision and stdout carries the final summary. The SDK equivalent is `compileJourney(file, { signal, onProgress: event => console.error(event) })`. Each event contains the scenario name, expanded step path, selected mode and decision. A provider call emits `inferring` before dispatch and `generated` after validation. Wait for successful completion before using the lock.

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

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check streaming --json --send
miniperf compile miniperf.yaml --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --stream
```

With a shared HTTP provider use `--stream`. With separate providers add `--compile-stream` or `--runtime-stream` to the corresponding settings. The SDK option is `stream: true` on the provider. MiniPerf collects the response until it receives both a successful stop and `[DONE]` before using any actions or tool requests. A truncated stream fails without a second request. Installed agents and free MaxoPerf evaluation use their own transports. Use `--progress` to follow the test itself.

An `auth` result with `credentialRequired: false` means the endpoint also accepted the invalid credential. A `cancel` result of `not_observed` means the reply arrived first, so cancellation is unverified. A passed cancel confirms that MiniPerf stopped waiting and closed the connection or ended the agent process tree. The provider may still finish and bill the request.

If a gateway expects the key in its own header, add `--api-key-header NAME` next to `--api-key-env`. MiniPerf sends the variable's value verbatim in that header and omits bearer authorization. Include any scheme prefix in the value. Separate roles use `--compile-api-key-header` and `--runtime-api-key-header`.

```sh
miniperf compile --provider byo --endpoint https://gateway.example.com/v1 --model MODEL \
  --api-key-env GATEWAY_KEY --api-key-header api-key
```

To call the Anthropic Messages API directly, use `--provider anthropic`. It sends the key in `x-api-key`. A gateway can use `--api-key-header` and `--endpoint` as above. Streaming is not available for this provider.

```sh
miniperf ai probe --provider anthropic --model MODEL --api-key-env ANTHROPIC_API_KEY --check compile --json
```

### Estimate requests and cost

Every probe result carries an `estimate` with its request limit, concurrency and reply size limit. `miniperf doctor` adds one for a project with runtime AI steps, based on the planned users, iterations and follow-up decisions. Compilation requests are extra, and a duration or unbounded loop has no request limit. MiniPerf ships no price list. Pass your own price per request to get an upper bound in USD.

```sh
miniperf doctor miniperf.yaml --provider codex --cost-per-request 0.01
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

For a live check, start `node examples/journey/server.mjs` in another terminal and install Chrome. Choose one pair below. The probe sends only generated test data. Continue to the browser run only if the probe reports `"status":"passed"`. The run opens the [reservation fixture](../examples/journey/free-runtime.yaml), clicks Reserve, checks the text locally and sends the visual assertion, masked screenshot and observation metadata to the selected agent. Visible private content can survive masking.

**Cursor** uses `cursor-agent` on PATH. The probe can inherit `CURSOR_API_KEY`, while the separate runtime adapter needs an explicit binding to use that key. To check the same account, add `--api-key-env CURSOR_API_KEY` to the probe and `--runtime-api-key-env CURSOR_API_KEY` to the run, or unset that variable and use saved sign-in for both.

```sh
miniperf ai probe --provider cursor --check vision --json --send
miniperf run examples/journey/free-runtime.yaml --runtime-provider cursor --json
```

**Antigravity** uses `agy` on PATH and its own sign-in. Omit API key flags.

```sh
miniperf ai probe --provider agy --check vision --json --send
miniperf run examples/journey/free-runtime.yaml --runtime-provider agy --json
```

Start with the session default. To pin a model, use an exact ID advertised by the ACP session with `--model ID` on the probe and `--runtime-model ID` on the run. If the agent advertises no model IDs, omit both flags. MiniPerf checks image support before sending the prompt. If negotiation fails, check the installed CLI version, login and model selection. A successful text compile does not establish vision support. Neither agent accepts MiniPerf’s HTTP streaming flags.

For an automation client, preview with `probeJourneyProvider({provider: 'cursor', signal}, 'vision')`. After approval, pass `true` as the third argument and require `status === 'passed'` for that configuration. Repeat with `provider: 'agy'` if switching agents. A run sends page evidence separately from the synthetic probe.

### Select a step to compile

Use one selector at a time. Choose a single scenario with `--scenario` in a multi-scenario project. Select a leaf by unique ID, path or one-based ordinal. The ordinal counts all leaves, including non-AI steps in both branches. A step selection needs a current prefix. Use `--until` to rebuild prerequisites. Finish partial work with a full compile before frozen replay. Preview can use deterministic or cached actions and fails if inference is required.

## Compile against a live browser

Use a disposable target with synthetic data. **Live compilation executes steps.** It can issue requests, click buttons and change server state before a lock is written. A later failure preserves the previous lock but cannot reverse earlier actions. Inspect the target before you retry.

Start the [library server](../examples/journey/server.mjs) as above. From the repository root, compile [the browser example](../examples/journey/live.yaml) once and check the lock before running it.

```sh
miniperf compile examples/journey/live.yaml --live --progress
miniperf run examples/journey/live.yaml --frozen --json
```

On the first compile, Chrome opens the library page. The compiler matches `Click Reserve book` to one visible button by accessible name, clicks it and checks the status. Look for `role: button` and `name: Reserve book` in `examples/journey/live.lock.yaml`. The replay opens a new session and repeats the reservation. Both commands work without an inference account.

To let a model choose a target, change the instruction to `Select the reservation button` and point the command at your running local model. Replace MODEL with its served model name.

```sh
miniperf compile examples/journey/live.yaml --live --progress \
  --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL \
  --share-page --allow-generated
```

- `--share-page` permits sending accessible button and link names to the selected provider. Labels may contain personal data. The live target list omits input values, raw HTML and screenshots. Instructions, directives and results from explicitly granted AI tools are separate inputs.
- `--allow-generated` permits the compiler to act on a provider selection, including previously generated actions from a lock. For a new provider selection, begin the instruction with click, choose, select, tap, press or activate. The provider chooses an ID from the unique visible targets allowed by the runtime masking and link policy. If the page replaces that element before the reply arrives, compilation stops. Use an explicit locator when labels repeat.
- `--trust-tools` separately authorizes reviewed tools, executable paths and remote browser connections. Check the destination and tool sources first.

Select one scenario and one browser with `--scenario` and `--browsers` when needed. The compiler runs one pass through the selected steps, regardless of load settings. Partial compilation replays prerequisites. Live mode supports browser and API actions, transactions, expanded flows, extraction, headers, trusted calls, assertions, branches and loops. Runtime steps require [explicit evaluation](#compile-through-runtime-ai-steps). Live mode accepts [reviewed page scripts](#run-reviewed-page-scripts) with explicit variable access. Use ordinary compilation for lifecycle hooks, frame switches, file actions and scripts without a `vars` mapping. Preview and frozen compilation cannot be combined with live mode.

The SDK uses the same path. This example operates on the original exact-name instruction.

```js
import {compileJourney} from '@maxoperf/miniperf';

await compileJourney('examples/journey/live.yaml', {
  live: true,
  signal: AbortSignal.timeout(30000),
  onProgress: ({path,decision}) => console.error(path,decision)
});
```

## Use the Node API

Run `node sdk.mjs` from the example directory with the fixture running. The [complete example](../examples/journey/sdk.mjs) imports the same planning, compilation and execution functions used by the CLI. Keep the abort signal alive for the entire run. The sample callback receives measurements as users execute. The returned report identifies the results directory. A failed operation can reject the promise, so collect results in a finally block when debugging failures.

## Extend the test

The library example calls JavaScript. You can also save this Python function in `price.py` next to a separate project.

```python
def total(*, quantity, cents):
    return quantity * cents
```

```yaml
tools:
  price:
    python: ./price.py
scenarios:
  totals:
    steps:
      - forEach: [1, 2]
        as: units
        steps:
          - call: price.total
            with: {quantity: "${units}", cents: 100}
            save: total
          - assert: {expression: "total >= 100"}
```

Run with `--trust-tools`. Each Python invocation receives keyword arguments. Executable tools use `command` and an optional `args` list. HTTP tools use `http` with a URL. An executable reads stdin and writes stdout. HTTP receives a POST. Both accept `{"schemaVersion":1,"method":"total","arguments":{"quantity":2,"cents":100}}` and return `{"schemaVersion":1,"result":200}`.

The [tool sources project](../examples/guided/tool-sources.yaml) runs all three against a local service.

To call an MCP server from a journey, declare its transport and bind a tool namespace. Replace the server command and method with ones your server provides.

```yaml
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs]}
tools:
  inventory: {mcp: warehouse}
scenarios:
  stock:
    steps:
      - call: inventory.lookup
        with: {sku: book}
        save: available
```

For Streamable HTTP, replace the command and arguments with `url`. Scope access to trusted servers. Tool calls can have external effects. Verify the outcome before retrying a failed call.

Within one run, users can publish and await values, increment counters, push and pop queue items, and meet at a barrier. Set a timeout on each wait in case a user never reaches it. The default is 30 seconds. When a user fails in a journey with shared actions, MiniPerf interrupts the other users, including blocked readers. Reducing concurrency lets active iterations finish. Make sure enough users remain to reach the next barrier.

The same limits apply on one runner and across coordinated workers. Each JSON value can occupy up to 64 KiB, including quotes and escapes. Shared variables, including initial values, allow 1,024 names and 512 KiB combined. All queues together allow 1,024 pending items and 4 MiB. A write over the limit fails the run. Reduce the payload or drain the queue more often. Each new run starts with its declared variables and empty queues.

## Share a queue across two local workers

The [handoff journey](../examples/journey/shared-workers.yaml) needs no browser, provider or external service. User 1 pushes order 17 onto a queue. User 2 removes it and checks the ID. Both increment the same counter and wait at a barrier before checking that the counter reached two. The queue and barrier each have a five-second timeout.

From a built checkout, run both users on one worker first.

```sh
miniperf run examples/journey/shared-workers.yaml --frozen --json
```

Expect `completed: 2` and `failed: 0`. On a Unix host, try the [Node SDK supervisor](../examples/journey/shared-workers.mjs) with the same file.

```sh
node examples/journey/shared-workers.mjs
```

The supervisor checks the single-worker result, then starts two concurrent SDK assignments in the same Node process. Each assignment runs one partition. The two partitions coordinate over a local Unix socket. On success the script prints the completed iteration counts and removes its private temporary directory.

```json
{"localCompleted":2,"completedByWorker":[1,1]}
```

To adapt the supervisor, keep these constraints in mind.

- Create a private directory with a short path. Call `startJourneyCoordinator` once with a run ID, the ordered list of unique runner IDs and that directory. Use a fresh output directory per worker. For revocable leases, [recheck worker access](#recheck-worker-access-during-a-run).
- Start every partition concurrently with the same frozen project, scenario manifest and identical initial `variables.shared` values. Use JSON values only. Keep project tools, MCP servers and hooks out of coordinated runs.
- Assign worker `i` the runner ID at index `i`, `partition: {index: i, count: runnerIds.length}` and `shared: {path: hub.path, token: hub.tokens[i]}`. Give each worker only its own single-use token. Keep tokens out of YAML, logs and archives.
- Bound the run with an abort signal and call `await hub.close()` in `finally`. If a connection drops during a queue read or increment, the operation may already have taken effect. Check the results before starting a fresh run with a new coordinator. Never replay an uncertain operation.

A supervisor can also spawn CLI processes. Give each child its own `MAXOPERF_RUN_ID`, `MAXOPERF_RUNNER_ID` and `MAXOPERF_SCENARIO_MANIFEST` assignment, plus `MAXOPERF_SHARED_SOCKET` and `MAXOPERF_SHARED_TOKEN` from the hub. Pass `--frozen --worker-partition I/N` and a separate output directory. All workers use the same run ID. The supervisor must remain alive until they finish.

The coordinator waits up to 30 seconds for the roster. A worker failure interrupts active peers, including blocked readers. Each step reads the latest shared values at its start. Use `await` or a barrier to order dependent operations.

## Share state across hosts with mutual TLS

Use an explicit SDK supervisor for workers on separate hosts you control. The [handoff journey](../examples/journey/shared-workers.yaml) and [partition rules](#share-a-queue-across-two-local-workers) stay the same. The coordinator uses TLS 1.3 and verifies both peers. Neither coordinator enrolls workers in MaxoPerf. For managed execution, respect the [frozen plan's worker limit](#check-a-packed-run-before-allocating-workers) and fleet admission checks.

Provision a server certificate for `hub.test` and a distinct client certificate and private key for each worker. Supply certificates, keys and trusted CA certificates as PEM strings. The supervisor trusts the CA that issued the worker certificates. Each worker trusts the CA that issued the server certificate. Keep private keys on their respective hosts.

### Start the coordinator

In this example, `workerCerts` holds the public client certificates in runner order. Pin each leaf certificate using the lowercase SHA-256 hex digest of its DER bytes. Hashing the PEM text gives a different value. Bind to the IP address of an approved private interface reachable from the workers. Use a DNS name from the server certificate for `serverName`, even when connecting by IP. Port zero requests an available port.

```js
import {createHash, X509Certificate} from 'node:crypto';
import {startJourneyTlsCoordinator} from '@maxoperf/miniperf';

export async function supervise({runId, cert, key, ca, workerCerts, launch, authorize}) {
  const runnerIds = ['worker-0', 'worker-1'];
  const host = '10.0.0.1';
  const clientSha256 = workerCerts.map(pem =>
    createHash('sha256').update(new X509Certificate(pem).raw).digest('hex')
  );
  const hub = await startJourneyTlsCoordinator({
    runId, runnerIds, host, port: 0, cert, key, ca, clientSha256, authorize,
  });
  try {
    const results = await Promise.allSettled(runnerIds.map(async (runnerId, index) =>
      launch({
        runId, runnerId, partition: {index, count: runnerIds.length},
        host, port: hub.port, serverName: 'hub.test', token: hub.tokens[index],
      })
    ));
    return results.map((result, index) => {
      if (result.status === 'rejected') throw Error('Check worker ' + runnerIds[index]);
      return result.value;
    });
  } finally {
    await hub.close();
  }
}
```

Supply your own `launch` function and optionally [recheck worker access](#recheck-worker-access-during-a-run) with `authorize`. Use a private, authenticated channel to deliver each assignment only to its intended worker. Have the function wait for that worker's final result with a bounded timeout. Returning at dispatch would close the coordinator too soon. Keep the token out of command arguments, output, YAML and project archives.

### Connect each worker

Each worker combines its assignment with its own client credentials and server CA. Use the same frozen revision and manifest on both hosts. The example uses the [handoff manifest](../examples/journey/shared-workers.mjs) and a fresh output directory per worker.

```js
import {runJourney} from '@maxoperf/miniperf';

export async function runWorker(job, {file, manifestPath, directory, ca, cert, key}) {
  const {runId, runnerId, partition, host, port, serverName, token} = job;
  const shared = {tls: {host, port, serverName, ca, cert, key}, token};
  return runJourney(file, {
    frozen: true, directory, signal: AbortSignal.timeout(60000),
    assignment: {runId, runnerId, manifestPath, partition, shared},
  });
}
```

### Launch a CLI worker

On Unix, create a private regular file owned by the worker with mode `0600` outside the project. Use no symbolic or hard links. Write the entire `shared` object above as UTF-8 JSON with `tls` and `token` at the top level. Use `JSON.stringify(shared)` to preserve PEM line breaks. The file limit is 256 KiB.

Pass the absolute path in `MAXOPERF_SHARED_TLS_FILE`. Leave `MAXOPERF_SHARED_SOCKET` and `MAXOPERF_SHARED_TOKEN` unset. Remove the file after the worker exits. For a supervisor using run ID `demo`, the first worker could run the following command.

```sh
MAXOPERF_RUN_ID=demo MAXOPERF_RUNNER_ID=worker-0 \
MAXOPERF_SCENARIO_MANIFEST=/run/miniperf/manifest.json \
MAXOPERF_SHARED_TLS_FILE=/run/miniperf/worker-0.json \
miniperf run shared-workers.yaml --frozen --worker-partition 0/2 --output ./worker-0 --json
```

Launch `worker-1` concurrently with its own file, output directory and partition `1/2`. Expect one completed iteration and zero failures per worker. If a worker cannot join, check the selected port, server certificate name, trusted CAs, roster order and certificate digest for that slot. Never disable verification or reuse a token. After an interrupted operation, reconcile any effects before starting a new run with fresh tokens.

### Keep TLS credentials in the supervisor

On Linux a Node supervisor can launch the CLI on a private socket pair. Use this when the worker process should never receive the coordinator token or TLS private key. Give each supervisor its own `shared` credentials from the TLS example. Each child receives only its run identity, manifest path and the descriptor number. Start all partitions concurrently.

The [Node SDK launcher](../examples/journey/shared-relay.mjs) accepts the absolute paths to the CLI, journey, output directory and manifest. Call it once per partition. The supervisor reads credentials through your trusted provisioning channel and passes them to `relayJourneyWorker`.

```js
import {launchPartition} from './examples/journey/shared-relay.mjs';

await launchPartition({
  cli, file, output, manifestPath,
  identity: {runId, runnerId, partition},
  shared: {tls: {host, port, serverName, ca, cert, key}, token},
  signal
});
```

Derive `identity` from the trusted roster. For example, the first worker has `{runId: 'demo', runnerId: 'worker-0', partition: {index: 0, count: 2}}`. Keep descriptor 3 reserved for secret bindings. Do not mix descriptor 4 with a coordinator file, socket path or token in the environment. The supervisor checks the child's identity before sending the grant over authenticated TLS. Use an abort signal tied to cancellation and lease expiry. Losing a worker breaks pending waits across the group. Discard the run after an uncertain operation.

## Recheck worker access during a run

Both [Unix](#share-a-queue-across-two-local-workers) and [mutual TLS](#share-state-across-hosts-with-mutual-tls) supervisors can pass an optional async `authorize` function to the SDK coordinator. Use it when a worker's lease can expire while the test runs. Token and certificate checks still apply. The supervisor supplies the policy. This option grants no MaxoPerf fleet admission.

For example, provide a trusted `checkLease` function that checks the current lease against the run, worker, partition index and count, and approved journey digest. Forward the abort signal to the lookup. The journey digest identifies the coordinated execution and is distinct from the TLS certificate fingerprint.

```js
import {inspectJourneyCoordinationDigest, startJourneyCoordinator} from '@maxoperf/miniperf';

export async function startWithLeases({runId, runnerIds, directory, file, manifestPath, checkLease}) {
  const approved = await inspectJourneyCoordinationDigest(file, manifestPath);
  const authorize = async ({runId, runnerId, partition, digest, phase}, signal) => {
    if (digest !== approved) return false;
    const allowed = await checkLease({runId, runnerId, partition, digest, phase}, signal);
    return allowed === true;
  };
  return startJourneyCoordinator({runId, runnerIds, directory, authorize});
}
```

Compute the expected digest from an independently verified, read-only copy of the approved project and the supervisor’s scenario manifest. The SDK binds scenario IDs in execution order and resolves the frozen steps and dependency hashes without launching a browser or sending test requests. Pass an optional third argument, an abort signal, to cancel inspection. Keep the approved archive revision and engine version pinned separately. A digest reported by a worker cannot establish its own approval.

Pass the same callback as `authorize` in the options to `startJourneyTlsCoordinator` for remote workers. Only a literal `true` within three seconds permits the operation. A thrown error, timeout or any other return value denies access and disconnects the whole group. Keep the lookup fast and safe to repeat.

| Phase | When the coordinator checks access |
| --- | --- |
| `join` | Once the whole roster has connected, check every worker before releasing the group. |
| `dispatch` | Before each shared operation, including a snapshot read and the final `done` message. |
| `reply` | After an asynchronous operation completes, before delivering its result or error. A worker can lose access while waiting at a barrier or for a queue item. |

The coordinator does not poll idle workers. If a lease is revoked, have the supervisor call `await hub.close()` immediately to disconnect the group, including idle workers and blocked readers. A denied reply cannot undo an increment or dequeue that already happened. Reconcile the outcome before starting a new run.

## Connect an editor agent

Launch `miniperf mcp --workspace /absolute/path/to/project` as a stdio server. Start with `project_validate` and a relative path. Call `journey_compile` with `{"path":"miniperf.yaml","frozen":true}` to check a lock offline. Omit frozen to preview deterministic compilation. Neither call executes the test.

For edits to an existing file, use `project_preview` with the path and proposed content. Review the diff. Applying requires a server started with `--allow-writes`, the original content proposal, preview ID, base digest, explicit confirmation and client approval. A changed flow invalidates the preview. Use fresh previews after edits. For a local HTTP fixture, start the server with `--workspace /absolute/path/to/project --allow-local-run http://127.0.0.1:41417`. Try this project with the library server.

```yaml
scenarios:
  check:
    steps:
      - request: {url: http://127.0.0.1:41417/record, status: 200}
      - request: {url: http://127.0.0.1:41417/api/books, status: 200}
```

Call `journey_debug` with `{"schemaVersion":"1.0.0","path":"check.yaml"}`. Review the exact requests in the approval prompt. The second request should fail because it lacks the required reader header. Change its expected status to 401 to test access denial, then run again. The report lists each attempt in order with its outcome and elapsed milliseconds. It excludes response bodies.

For API extraction and Chrome actions in the same session, [step through a mixed journey](assistants.md#step-through-a-mixed-journey). This uses a separate permission and an offline browser.

The debug command accepts one scenario with up to ten literal GET attempts to the configured origin, including [retries](#retry-a-busy-http-endpoint). Review `maxRequests` and each retry policy before accepting. It disables redirects and cookies, caps each response at 1 MiB and allows 15 seconds for execution. To evaluate the status and masked body with a local model, use [the separately approved HTTP assertion tool](assistants.md#check-a-local-api-response-with-a-model). For custom headers or project tools, use the CLI or Node API. The MCP run operator has a separate local workload contract.

## Keep edits reviewable

An editor can work directly with the YAML string using the package exports below. This example changes a scalar in memory. Preview the diff and validate the result before saving.

```js
import {inspectJourney, editJourney} from '@maxoperf/miniperf';

const source = 'scenarios: {demo: {steps: [{go: "https://example.test/"}]}} # keep\n';
const view = inspectJourney(source, 'demo.yaml');
const step = view.steps[0];
if (step && !step.readOnly) {
  const next = editJourney(source, [
    {path: [...step.path, 'go'], value: 'https://example.test/cart'}
  ]);
  console.log(next);
}
```

Source inspection returns step locations and read-only flags. An empty draft can be edited before it has executable steps. Scalar edits preserve surrounding text. Use a text editor for structural changes or unsupported constructs.

### Change a named flow without losing comments

For a line such as `- Use Cart # customer path`, pass the step's own path to `editJourney`. For `- ai: Use Cart`, append `'ai'` to that path. The [SDK example](../examples/journey/edit-flow.mjs) changes one call from Cart to Checkout, checks the surrounding text byte for byte and confirms both resolved AI steps came from the new flow. Run `node examples/journey/edit-flow.mjs` in a built checkout. It writes only a temporary project and makes no requests.

If a mapping contains two actions, `miniperf plan` reports both locations. For example, a diagnostic like `flow.yaml:3:5 request conflicts with use at 2:5` points to the second key first. Move the request to a separate list item. These checks also cover nested branches, loops and imported flows. Request bodies and tool arguments can still contain keys named after actions.

To create a file through MCP, start the server with `--allow-writes` and call `project_create` with a filename such as `demo.yaml` and the proposed YAML in `content`. Review the proposal before accepting the client prompt. Creation only accepts new YAML files at the workspace root. It cannot replace an existing project or lock.

## Understand a frozen run

Commit the YAML, its dependencies and the reviewed lock together. Compilation records per-scenario hashes for resolved flows, instruction files, page maps, declared datasets, browser uploads, referenced tools and their static local JS or TypeScript imports. A change to one flow invalidates its consumers. Use `compile --scenario NAME` to refresh a selected lock, then inspect the diff. A changed CSV affects every scenario because datasets are loaded at project scope.

Local imports must use literal paths. The lock cannot capture the contents of a remote service, an interpreter found on PATH, generated code or the complete package tree. Use package-manager locks and a pinned execution environment as well. Keep credentials outside the source and use named bindings. A hash comparison detects drift but cannot establish who approved a lock.

## Add a code library

Copy your own page objects or helpers into a project from a Git commit or a MaxoPerf workspace library. MiniPerf writes them to `libraries/NAME/`. From there they are ordinary project files. Tool pins, `--frozen` runs and project bundles cover them, so execution needs no Git access and no account.

Preview first, then apply the revision you reviewed. Replace `OWNER/REPO`, `FULL_SHA` and `REVIEWED_SHA`.

```sh
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path pages
miniperf project add-library auth --git https://github.com/OWNER/REPO.git --commit FULL_SHA --path pages \
  --apply --revision REVIEWED_SHA
```

Declare the files you want to call as [project tools](#inspect-project-tools).

```yaml
tools:
  auth:
    module: libraries/auth/login-page.ts
    class: LoginPage
    inject: [page]
```

`--commit` takes a full commit SHA. Branches and tags are refused, because they move. Git uses your own credential setup. Keep passwords out of the URL. The command downloads files without running them. It skips hidden files, `node_modules` and key files such as `*.pem`, and refuses links and submodules. A library holds up to 256 files and 8 MiB. Install its third-party packages in your project as usual.

`library.json` in the new directory records the source and a hash per file. To update, review and remove `libraries/NAME/`, add the new commit and compile again.

For a workspace library, set `MAXOPERF_API_KEY` and `MAXOPERF_ACCOUNT_ID`. Set `MAXOPERF_WORKSPACE_ID` if two workspaces use the same name. `--library NAME` takes the latest version and `NAME@VERSION` a specific one.

```sh
miniperf project add-library auth --library auth@3
```

Workspace libraries need server support that is not released yet. MiniPerf expects these two read operations under `MAXOPERF_API_URL`, with bearer authorization and `X-Account-Id`.

| Request | Response |
| --- | --- |
| `GET /v1/libraries?name=NAME&workspaceId=ID` | `{"libraries":[{"libraryId":"lib-0123456789","name":"auth","latestVersion":3}]}` |
| `GET /v1/libraries/{libraryId}/versions/{version}/files` | `{"version":3,"files":[{"path":"login.mjs","sha256":"HEX","contentBase64":"..."}]}` |

A version is immutable. MiniPerf checks every file hash and applies the same path and size limits as for Git.

## Import selected MCP methods

Start from an existing agent configuration in the project directory. MiniPerf looks at `.mcp.json` by default. Choose another workspace JSON file with `--from`, for example `.cursor/mcp.json`. Paths are relative to the project file. Provide strict JSON with exactly one of `mcpServers` and `servers`. Local script paths may start with `${workspaceFolder}/` and HTTP servers can use either `url` or `httpUrl`. Resolve editor inputs, comments and credentials separately. The command lists server names and supported transports. It never searches your home directory or contacts a server.

Try this in a built checkout. Review the [configuration](../examples/journey/warehouse.config.json), [server source](../examples/journey/warehouse.mjs) and [starter](../examples/journey/stock.yaml). Make a working copy in the same directory so the script resolves correctly.

```sh
cd examples/journey
cp -n stock.yaml my-stock.yaml
miniperf project import-mcp my-stock.yaml --from warehouse.config.json
miniperf project import-mcp my-stock.yaml --from warehouse.config.json \
  --server warehouse --as inventory --method lookup
```

`--from` also accepts a copy of a Codex `config.toml` in the workspace and reads its `[mcp_servers.NAME]` tables. Entries with `env`, tokens, headers or other settings are left for manual review.

The preview shows the selected server, namespace, methods and a revision. Repeat `--method` to select more methods. For automation, use `--json` and keep the returned `revision` with the review. After reviewing the source, replace `REVIEWED_SHA` with that value.

```sh
miniperf project import-mcp my-stock.yaml --from warehouse.config.json \
  --server warehouse --as inventory --method lookup --apply --revision REVIEWED_SHA
miniperf project tools my-stock.yaml
miniperf compile my-stock.yaml
miniperf run my-stock.yaml --trust-tools --frozen --json
```

Check that only `inventory.lookup` appears with AI disabled. The new server and method declarations go into your project YAML. Review the resulting diff before running. The import refuses to replace an existing namespace or server. If the project, JSON file, entry script or method selection changes, obtain a fresh preview. The review does not cover interpreter binaries, transitive imports or remote server changes.

Supported automatic imports include a single project-local Node or Python script and HTTP MCP endpoints over HTTPS or loopback. Keep tokens out of URLs, names and paths. Files must be regular UTF-8 files up to 1 MiB without symlinks or hard links. Custom launchers, environment entries, headers, URL credentials, queries and fragments require manual configuration. Import grants direct access to only the selected methods. Subsequent execution still needs `--trust-tools`. [AI access](#let-ai-consult-a-tool) requires additional explicit grants.

## Inspect project tools

Inspect the [inventory project](../examples/journey/inventory.yaml) and its [stdio server](../examples/journey/warehouse.mjs). Run these commands from the repository root.

```sh
cd examples/journey
miniperf project tools inventory.yaml
miniperf project tools inventory.yaml --json
```

Look for `inventory.lookup(sku)`, a 10-second timeout and AI eligibility. In JSON, `inventory.lookup` lists `["compile", "runtime"]` under `aiPhases`. An empty list means no AI access. Page objects with `ai: true` list only `runtime` because a compiler consultation has no live page. You can still [schedule a future call](#compile-a-tool-call-for-replay) from a compile instruction. The offline catalog reads declarations only. You can inspect a project before installing its modules, starting a browser or supplying credentials. The [local agent](assistants.md#inspect-a-project-before-editing) can read the same catalog.

A `module` tool can be a plain JavaScript or TypeScript file, with no SDK import. TypeScript needs Node.js 22.18 or later and may use type annotations only, so `enum` and other syntax that needs compiling fails. A `package` tool names an installed npm package. MiniPerf loads its `require` entry, or its `import` entry when the package has no other.

Use `--json` to check `effects` and `permissions` on each namespace. For `inventory`, `start-process` means that even connected discovery can start the warehouse command. The offline listing starts nothing.

| Permission | What to check |
| --- | --- |
| `localExecution` | `trust-tools` requires `--trust-tools` in the CLI or `trustTools: true` in the SDK. Review the code or destination first. |
| `connectedDiscovery` | `trust-tools` allows an explicitly trusted CLI connection to one MCP namespace. Other sources report `unsupported`. |
| `managedExecution` | The stdio example reports `unsupported`. Only fixed resource methods on a versioned MCP tunnel can report `resource-review-required`. Follow the [frozen project review](#approve-fixed-mcp-resource-reads) before seeking approval. |

The primary effect is `load-module` for JavaScript modules and packages, `start-process` for commands, Python and stdio MCP, or `http-request` for HTTP and tunneled MCP. Additional entries identify page injection (`page-access`), nonempty header or environment settings (`configured-headers`, `configured-env`) and a required tunnel (`tunnel-binding`). These describe how MiniPerf reaches the tool. A method can have other effects, including writes. The catalog cannot verify the method’s behavior.

Review the server command, arguments, environment and source before connecting. For HTTP servers check the destination and headers. Connecting can run arbitrary startup code or transmit credentials. Give the **tool namespace** (`inventory`) even when the server has a different name (`warehouse`).

```sh
miniperf project tools inventory.yaml --connect inventory --trust-tools --json
```

This starts one server and lists methods without calling them. Add `--descriptions` to include the declared `description` values. Review them before you share the output. The SDK and the local agent omit them. For a server that advertises an output schema, the connected listing also shows its top-level output names and types. Check for `server.version` of `1.0.0`, a required string input named `sku` and an empty `server.missing` array. A missing declared method produces a report and exit code 1. Check spelling and server version before changing the grant. Discovery stops on repeated cursors, beyond 16 pages or 512 methods, or after the shorter of the configured timeout and 30 seconds.

- A `functions` map restricts direct calls. Extra methods appear as blocked. Omitting the map permits dynamic direct calls and grants no AI access.
- `ai: true` makes a method eligible. [Grant it to a specific step](#let-ai-consult-a-tool) and explicitly trust execution when running.
- Compare advertised inputs manually. Discovery checks method presence. It cannot verify parameter compatibility, effects or results. Treat names from the server as untrusted and keep secrets out of identifiers.

To exercise the reviewed example, compile and run it. The server returns three copies of the book. The assertion fails if the saved quantity is zero.

```sh
miniperf compile inventory.yaml
miniperf run inventory.yaml --trust-tools --frozen --json
```

## Try or add one tool

Call one declared method without running a journey. This executes the tool, so review it first and pass `--trust-tools`. Add `--json` for a JSON result. Configured credentials are replaced with `***` in the output, and results over 256 KiB are refused. Page classes need a live page and cannot be tried this way.

```sh
miniperf project tools try inventory.lookup inventory.yaml --args '{"sku":"book"}' --trust-tools
```

Add a module, package, Python, command or HTTP tool with only the methods you name. The first command previews the YAML. `--write` saves it. Nothing is loaded or started, the method gets no AI access and an existing namespace is never replaced. Name the source with `--module FILE`, `--package NAME`, `--python FILE`, `--command CMD` or `--http URL`. `--arg=VALUE` passes one argument to a command and can be repeated. For MCP servers use `miniperf project import-mcp`.

```sh
miniperf project tools add stock miniperf.yaml --module stock.mjs --function lookup:sku
miniperf project tools add stock miniperf.yaml --module stock.mjs --function lookup:sku --write
```

## Bind an MCP server through a tunnel

A developer can use a loopback MCP server while a teammate uses a different HTTPS endpoint. Keep the alias and path in Git. Supply the origin at launch. This requires journey schema 1.13.0 or later.

```yaml
mcp:
  servers:
    warehouse:
      tunnel: stock
      path: /mcp
      expectedVersion: "1.0.0"
```

Try the [inventory project](../examples/journey/mcp-tunnel.yaml) from a built checkout. In one terminal run `node examples/journey/warehouse-http.mjs`. Leave the server running. In another terminal run the following commands.

```sh
cd examples/journey
export STOCK=http://127.0.0.1:41419
miniperf plan mcp-tunnel.yaml --explain
miniperf project tools mcp-tunnel.yaml
miniperf project tools mcp-tunnel.yaml --connect inventory --trust-tools --tunnel stock=STOCK
miniperf compile mcp-tunnel.yaml
miniperf run mcp-tunnel.yaml --frozen --trust-tools --tunnel stock=STOCK --json
```

The plan lists `stock`. Offline discovery reports `mcp-tunnel`. Connected discovery checks the version and lists `inventory.policy`. The test reads the warehouse policy directly, then checks that the scheduled AI call returns the same text. No model or MaxoPerf account is needed. Stop the fixture with Ctrl+C.

From the same directory, the SDK equivalent for replay is

```js
import {runJourney} from '@maxoperf/miniperf';

await runJourney('mcp-tunnel.yaml', {
  signal: AbortSignal.timeout(30000),
  directory: 'results/stock',
  frozen: true,
  trustTools: true,
  tunnels: {stock: process.env.STOCK}
});
```

To let a compiler consult the resource, declare `ai: true` on the method and include `tools: [inventory.policy]` on the AI step. Pass the same tunnel and trust options to `compileJourney` with your compiler, or use `--tunnel stock=STOCK --trust-tools` with a CLI compiler provider. For a required runtime lookup, use `tools: [{call: inventory.policy}]`. Review what the provider will receive. Frozen replay can still contact the server and read fresh data.

Use an HTTPS origin or loopback HTTP. The fixed path accepts letters, digits, underscores, dots, tildes, hyphens and slash separators. Redirects, traversal, query strings, custom headers and credentials are rejected. Only use a server you trust. Binding a ready origin opens no public port. Matching development releases allow [separately approved fixed resource reads](journeys.md#approve-fixed-mcp-resource-reads) on one deterministic worker. The [worker qualification path](journey-internals.md#verify-a-worker-resource-grant) covers fixed reads with a separate supervisor grant. For compiler-only tools, review a separate frozen copy before cloud transfer.

To expose a local MCP server or app to another session with per-capability consent and credentials, use [`miniperf connect`](connect.md).

## Read an MCP resource

Use a resource when a server already publishes reference text, such as a warehouse policy. Give the URI a local name under a declared MCP namespace. This needs journey schema 1.12.0 or later.

```yaml
tools:
  inventory:
    mcp: warehouse
    functions:
      policy:
        resource: warehouse://books/policy
        ai: true
```

Read the [complete example](../examples/journey/resource.yaml) and [server](../examples/journey/warehouse.mjs). From a built checkout, run these commands.

```sh
cd examples/journey
miniperf project tools resource.yaml
miniperf project tools resource.yaml --connect inventory --trust-tools --json
miniperf compile resource.yaml
miniperf run resource.yaml --frozen --trust-tools
```

For an offline SDK review, pass the project YAML text to `inspectJourneyTools`. It returns the same catalog as `miniperf project tools --json` and the local agent's `project_tools`.

```js
import { readFile } from 'node:fs/promises'
import { inspectJourneyTools } from '@maxoperf/miniperf'

const yaml = await readFile('resource.yaml', 'utf8')
const { tools } = inspectJourneyTools(yaml)
for (const tool of tools) {
  console.log(tool.namespace, tool.effects, tool.permissions)
  console.log(tool.methods.filter(method => method.resource))
}
```

Connected inspection checks whether the server lists the declared URI. Look for `inventory.policy` under `server.resources`. Discovery reads no content. The example uses a direct `call`, then schedules a second read with `Call inventory.policy`. Both reads happen during execution. Frozen replay pins the declaration and reads the current text each time.

For a visual check, add `tools: [{call: inventory.policy}]` to the runtime step. A string grant lets a compiler or evaluator decide whether to read it. Both AI paths require `ai: true`, explicit step access and tool trust. Review the content before sharing it with a provider. Leave AI disabled for direct reads of private data.

Resource methods take no arguments. Use a fixed URI without credentials, interpolation, query or fragment. MiniPerf asks the configured MCP server to read it over stdio or Streamable HTTP. It accepts a single matching text item up to 64 KiB. AI results also pass the smaller 16 KiB JSON and sensitive data checks. Binary files, templates and multiple items are unsupported. A tool with the same name cannot substitute for a resource.

## Check an MCP server version

The inventory project expects the stdio server to report `1.0.0`. Use the same optional field for a remote server.

```yaml
mcp:
  servers:
    warehouse:
      url: https://warehouse.example.test/mcp
      expectedVersion: "1.0.0"
```

Use a quoted string of one to four numeric components. MiniPerf compares the exact server version from the MCP handshake. A mismatch stops the connection before listing or calling tools. This applies to discovery, direct calls, hooks and AI consultations. A process may already have started or received credentials during initialization. The version is self-reported, so review the service and its source independently.

On mismatch, check the selected endpoint or local installation and its release notes. Restore the reviewed version or review the new release, edit `expectedVersion` and recompile affected scenarios. Changing the declaration invalidates their frozen locks. Without a pin, the catalog can display a numeric version and the client accepts other versions too.

## Tool calls, failures and receipts

MiniPerf never sends a failed or cancelled tool call again. Check its effects before you run it again.

A failed call names the tool and one of these codes: `tool_error` (the tool reported failure), `protocol_error` (an MCP JSON-RPC error), `disconnected`, `timeout` (the call passed its `timeoutMs`), `invalid_output` (a reply MiniPerf cannot read) or `failed`. The message never includes text from the tool or server. When an MCP server restarts or a connection attempt fails, one call can fail and the next call connects again.

A local run appends one line for each direct and hook call to `<run id>.tools.ldjson` in the results directory. It records `callId`, tool name, outcome, duration, hook and, for a user's calls, scenario, user and iteration. It records no arguments or results. `callId` identifies one invocation, so a tool can use it as an idempotency key. Module functions receive it as `context.callId`, HTTP tools as the `Idempotency-Key` header and MCP servers as `_meta["miniperf/callId"]`. Python and command tools and page classes do not receive it. Calls that a model requests are bounded separately and have no receipt. Managed runs write no tool receipts.

Tools cannot call other tools, and a hook's own call runs no `Tool` hooks, so tool calls never recurse.

## Compile a tool call for replay

The [inventory example](../examples/journey/inventory.yaml) calls the warehouse twice per user iteration. The first step calls the function directly. The second lookup uses an explicit AI instruction that the compiler can resolve locally.

```yaml
- ai:
    instruction: 'Call inventory.lookup with {"sku":"book"}'
    tools: [inventory.lookup]
  save: checked
- assert: {expression: "checked.quantity > 0"}
```

Open `inventory.lock.yaml` after compilation. The native entry records one `call: inventory.lookup` with `sku: book`. Ordinary compilation and preview for this instruction need no inference, start no server and leave the quantity unknown. At execution the regular tool handler runs the function and assigns the result to `checked`. A frozen run still needs access to the server.

| Operation | Inventory lookups for the example |
| --- | ---: |
| `project tools`, including connected discovery | 0 |
| Agent `journey_compile` preview | 0 |
| `compile inventory.yaml` | 0 |
| `compile inventory.yaml --live --trust-tools` | 2 |
| `run inventory.yaml --frozen --trust-tools` | 2 |

Use exactly one method in `tools` and set `ai: true` on its declaration. Supply named scalar values in a JSON object with unique keys matching any declared parameter list. Omit `with` for a no-argument method. Keep sensitive data out of instructions and locks. Use a direct YAML `call` for structured arguments or private bindings. A model cannot add an executable call to the lock. Editing the method or arguments in the lock fails source verification even if you recompute the output digest. Recompile from the reviewed YAML with a MiniPerf version that understands tool actions.

When the compiler needs a tool's answer to decide what action to generate, follow the next section. Such a consultation can have effects during ordinary compilation.

## Require evidence for a visual check

When a visual check depends on a warehouse lookup, put the call inside the runtime step. MiniPerf asks the warehouse first and sends the result and screenshot together. The model can still misinterpret either one. For a strict stock threshold, also use a direct call and a deterministic assertion as in the [inventory example](../examples/journey/inventory.yaml).

```yaml
- ai:
    mode: runtime
    instruction: Verify that the forest cover book is shown and the warehouse reports positive stock.
    tools:
      - call: inventory.lookup
        with: {sku: book}
```

Try the [complete project](../examples/journey/runtime-lookup.yaml) with journey schema 1.11.0 or later. Review the [warehouse MCP server](../examples/journey/warehouse.mjs), then start the library with `node examples/journey/server.mjs`. In another terminal, substitute your local vision model and endpoint.

```sh
miniperf plan examples/journey/runtime-lookup.yaml --explain
miniperf compile examples/journey/runtime-lookup.yaml --live --evaluate-runtime --trust-tools --runtime-provider local --runtime-model MODEL --runtime-endpoint http://127.0.0.1:8080/v1
miniperf run examples/journey/runtime-lookup.yaml --frozen --trust-tools --runtime-provider local --runtime-model MODEL --runtime-endpoint http://127.0.0.1:8080/v1
```

Both live evaluation and frozen execution invoke the tool. Use read-only methods with `ai: true` and literal, public JSON arguments. Omit `with` for a method without parameters. Each step visit can fetch up to four distinct methods in order. A wait reuses the same results. Missing grants, tool failures and unsafe results stop the decision. Required calls give the model no permission to change arguments or call the method again. Add a different method as a string to allow discretionary use. Free evaluation and managed runtime AI exclude project tools.

## Let AI consult a tool

Check compile-time lookups with `--check tools` and runtime lookups with `--check runtime-tools`. A model can pass vision and compilation while skipping a lookup during a visual assertion. A method grant lets the model ask for a result. It does not guarantee a call. When the test must consult inventory, use an explicit `call` step and assert its saved result.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check runtime-tools --json --send
```

For the SDK, use `probeJourneyProvider(config, 'runtime-tools')` to preview. After approval, pass `true` as the third argument. On failure, `toolCalled` describes the failed observation. Earlier observations may already have completed a lookup.

Grant only the methods a step needs. This example lets a compiler and a runtime evaluator consult the same inventory server. Supply the actual server file and a provider with visual support for the second step.

```yaml
mcp:
  servers:
    warehouse: {command: node, args: [warehouse.mjs]}
tools:
  inventory:
    mcp: warehouse
    functions:
      lookup: {ai: true}
scenarios:
  stock:
    steps:
      - go: https://example.test/items
      - ai:
          instruction: Select the first in-stock title
          tools: [inventory.lookup]
      - ai:
          mode: runtime
          action: assert
          instruction: Verify that the selected item is still in stock
          tools: [inventory.lookup]
```

The model receives each granted tool's `description` and argument names. For a method with `parameters`, it receives those. For an MCP method without them, it receives the input names, types and required flags that the server advertises. Server descriptions are not forwarded. A declaration that contains a configured credential reaches the model as a name only.

Choose `--provider` and add `--trust-tools` during compilation and runtime only after reviewing the project. Each method needs both a function grant and a per-step request. The provider can request up to four calls during one inference. Repeated requests with identical arguments are refused by the provider adapter. Review any side effects before retrying a failed step. Tool results can reach the selected model. Keep private data out of results even with credential filtering. Frozen replay reuses compiled actions and still allows explicitly configured runtime decisions. Preview never calls a tool.

### Ask a local model for exactly one click

Use this step when your approved MCP method `shop.locate` takes no arguments and returns a CSS selector. The model can ask MiniPerf for the selector. The lookup runs during compilation. The only browser action you authorize in this step is a click.

```yaml
- ai:
    instruction: Ask shop.locate with empty arguments for the reservation button CSS selector, then click it.
    tools: [shop.locate]
    action: [click]
```

Omit `action` for an open-ended task such as checkout. Keep `action: [click]` here so an unexpected typing step fails compilation. Review the selected target in the lock before replay. A list constrains the kinds and order of actions. It cannot prove the selector is correct.

First check the model with generated data.

```sh
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json
miniperf ai probe --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL --check tools --json --send
```

A passing probe requires a host request followed by an exact match to the returned selector. When `toolCalled` is true on failure, check the tool's effects before retrying. To exercise a real stdio server with a fresh selector and Chrome, use the [local model integration check](journey-internals.md#verify-a-local-model-with-an-mcp-server).

## Call WebSocket and gRPC services

`websocket` and `grpc` are journey steps next to `request`. They share variables, header scopes, step hooks, `assert`, `assert-jsonpath`, `extract`, `save` and `timeout` (default 30 seconds).

```yaml
version: 1
scenarios:
  orders:
    steps:
      - grpc:
          url: grpc://127.0.0.1:50051
          proto: orders.proto
          method: shop.Orders/Get
          message: {id: '42'}
          extract: {orderId: $.id}
      - websocket:
          url: ws://127.0.0.1:8080/events
          send: {order: '${orderId}'}
          assert-jsonpath: [{jsonpath: '$[0].order', expected-value: '42'}]
```

A WebSocket step connects, sends `send` (one value or a list, objects as JSON text), reads `receive` messages and closes with code 1000. `receive` defaults to 1 when the step sends something. The body is a JSON list of the received messages, so the first one is `$[0]`. Set `status` to a close code to wait for the server to close and expect that code. `protocols` selects subprotocols. Only text messages are supported. Upgrade requests carry the user's API cookies for the same origin.

A gRPC step uses `grpc://` for plain text or `grpcs://` for TLS. `proto` names a project file or a list of files, including every imported file. `message` uses the field names from the proto. Unknown fields and mistyped values fail before anything is sent. Project and scenario headers travel as metadata. `status` accepts a name such as `NOT_FOUND` or its number and defaults to `OK`. The body of a unary call is the reply object. A server streaming call returns a list of replies, and `receive` stops the stream after that many. 64-bit integers are returned as strings. Client streaming and bidirectional streaming are not supported.

Extracted credentials are redacted the same way as in `request` steps. Add `sensitive: true` to an extractor to redact another value.

A timeout, cancellation or lost connection after a message was sent is reported as `uncertain`. Check the effect before retrying. A gRPC method declared with `idempotency_level = NO_SIDE_EFFECTS` or `IDEMPOTENT` reports a plain timeout instead. Failure messages include the close or status code and leave out server text and header values.

## Schedule local load

```yaml
execution:
  - scenario: catalog
    concurrency: 4
    rampUp: 2s
    holdFor: 10s
    arrivalRate: 5
scenarios:
  catalog:
    steps:
      - request: {url: http://127.0.0.1:41417/record, status: 200}
```

Use camelCase for new native journeys. MiniPerf accepts both spellings in the execution block. Pick one spelling per option, even when the values agree.

| Preferred | Also accepted | Meaning |
| --- | --- | --- |
| `rampUp` | `ramp-up` | Time to bring users online |
| `rampWorkers` | `ramp-workers` | Number of independent ramps for the built-in HTTP executor |
| `holdFor` | `hold-for` | Time after the ramp |
| `arrivalRate` | `arrival-rate` | Iteration starts per second |
| `initialConcurrency` | `initial-concurrency` | Starting users per browser |

Keep third-party executor files in their original syntax. For generated load tests, see the [workload controls](live-control.md). Renaming a key changes the source hash, so recompile before frozen replay.

The scheduler staggers users over two seconds and admits new iterations for a total of twelve seconds. Use `duration` for a total that includes ramp-up. An explicit `iterations` caps each user's work even if time remains. The rate limits iteration starts across all users and browsers in this execution within one process. Slow iterations can lower throughput. The deadline lets work already in progress finish. For multiple managed workers, [set one release time](journey-internals.md#time-a-distributed-run) so the partitions share the rate, ramp and deadline.

To preserve a per-worker start schedule, use `executor: http` with `rampUp` and `rampWorkers`. With four users and two workers, each worker starts one user at release and one halfway through the ramp. Locally the same CLI can reproduce both schedules. Omit the option for one evenly staggered ramp across all users. The worker count must fit within concurrency and match the actual managed placement. Do not combine independent ramps with a native driver, browser selection, arrival rate or live resizing. Planning checks both arms of every branch. A `forEach` over page elements needs a browser even when its body only checks variables. Remove `rampWorkers` for that journey or iterate over an array of API data instead.

When migrating a repeat limit from Apiritif, combine `rampUp: 4s`, `rampWorkers: 2`, `iterations: 3` and `duration: 4s` with four users. Each user gets one initial visit even if a timer fires late. Repeat visits must start before the deadline. Draining, cancellation, an expired managed release or a pause through the deadline prevents new visits.

To compare admission rates and resource use across source revisions, run the [native HTTP journey benchmark](journey-benchmark.md).

### Resize a timed journey

Start the [library server](../examples/journey/server.mjs), then open the [resize example](../examples/journey/resize.yaml) in a second terminal.

```sh
miniperf plan examples/journey/resize.yaml --explain
miniperf run examples/journey/resize.yaml
```

The example starts two users, reserves four and shares eight iteration starts per second across the execution. To change it while running, press **c**, type **4**, press **Enter** and confirm with **y**. Try **1**, **0** and then **2**. Zero drains the current sessions. You can grow again before the original deadline. **s** permanently closes admissions after confirmation.

Set `initialConcurrency` between one and `concurrency` on an execution with `duration` or `holdFor`. Omit `iterations`. Both counts apply per browser, so two starting users and four reserved users on each of two browsers start four sessions with room for eight. The control panel takes the total across browsers on the selected runner. Without `initialConcurrency`, the full configured concurrency starts as before and the journey offers pause, resume and stop.

Watch the target, active count and draining count separately. A slow request can stay active after the command times out. After 30 seconds MiniPerf [cancels the retired user's work](journey-internals.md#drain-grace). Refresh the observations before adjusting again. Surviving users retain their cookies, browser context, per-user variables and data. A replacement starts with a new user ID and a fresh session. It also takes its own `unique-per-user` record, so size the data set for replacements as well as for the reserved users. Without a free record the replacement fails and the resize receipt is `partial`. A user that fails stops alone, as in a journey without `initialConcurrency`: the others keep running, the failed slot stays empty, the active count and receipts show the loss, and the run fails when it ends. A later resize fills its target from reserved slots that have not failed. It never restarts a failed user, and its receipt is `partial` when too few healthy slots remain. The run ends early only when no user is left running. The [SDK control guide](journey-internals.md#resize-a-journey-from-the-sdk) covers receipts and worker limits.

## Keep values between visits

Run [state.yaml](../examples/journey/state.yaml) with the library fixture running. From the checkout root, use `miniperf run examples/journey/state.yaml --json`. Expect two users and four completed iterations. Each user starts with book ID 0, extracts 17 from the catalog, and sees 17 at the start of their next visit. The reset restores 0 before the next lookup.

- The default `variablesLifetime: iteration` initializes plain variables on every visit. Use `virtualUser` to retain writes made by steps, extractions and hooks within one virtual user. Set it at the project level or override it in a scenario. Recompile a reviewed project after changing the lifetime.
- A declaration can depend on the current dataset row. Unless a step overwrote it, it still gets its current value on each iteration. A new dataset row never inherits an earlier user's state.
- Use `resetVariables: [bookId, coupon]` to restore declared defaults for the current iteration. A value created only by extraction or `save` becomes unset. Reading it before another write fails. Specify plain names. Nested paths and reserved scopes are rejected.
- A `scenario.name` value, such as `save: scenario.receipt`, lasts for one visit of the scenario. The next visit cannot read it, even with `variablesLifetime: virtualUser`. It is a separate name, so it never shadows a plain `receipt`, and `resetVariables` does not accept it. Declare starting values under `scenario.variables`, which override project `variables` of the same name.
- Use `user.cart` to retain one value independently of the plain variable policy. HTTP extractors accept the same explicit destination as a key, for example `extract: {user.cart: $.id}`. Only the form `user.<name>` is accepted besides plain names. Neither a reset nor a new iteration clears this explicit user scope. Use [shared operations](#share-a-queue-across-two-local-workers) for deliberate coordination across users. A variable reset leaves cookies and browser storage intact.


## Assign data to users and visits

Start the [library server](../examples/journey/server.mjs) with `node examples/journey/server.mjs`. In another terminal, try the [dataset example](../examples/journey/datasets.yaml).

```sh
miniperf doctor examples/journey/datasets.yaml
miniperf run examples/journey/datasets.yaml --json
```

Expect six completed visits. Each reader keeps one account and sends a fresh ticket on every visit.

| User | X-Reader | First X-Ticket | Second X-Ticket |
| --- | --- | --- | --- |
| 1 | Ada | visit-1 | visit-4 |
| 2 | Sam | visit-2 | visit-5 |
| 3 | Lee | visit-3 | visit-6 |

Each dataset takes one source. Use `rows` for inline records, `file: readers.csv` for a project CSV with a header row, or `generate` with `${row.id}` for a one-based sequence. Access a field through `${data.readers.name}`. Compile again after editing a CSV before running a frozen revision.

For a fixed run, count users across all selected executions and browsers. The default `unique-per-user` needs one record per user. For `unique-per-iteration`, multiply users by iterations for each execution and add those totals. Each execution takes a block in YAML order. Within a block, every round assigns rows in global user order. Request timing and worker count do not affect the assignment. With two workers in this example, one handles users 1 and 3 and consumes four tickets. The other consumes two.

Run `miniperf plan`, `miniperf doctor` or the local MCP tool `project_validate` to check capacity. By default, a short fixed dataset fails before the first request or tunnel connection. Use `exhaustion: reuse` only when repeating records is acceptable. The sequence then wraps to the first record, so concurrent users can share an account. Empty datasets still fail.

If any execution has a time limit, the total demand depends on runtime. Each worker draws from its own stripe of rows as sessions or visits start. Size each stripe for peak demand, including replacement users after resizing. A stripe can run out while another worker still has spare rows.

## Read response keys containing dots or spaces

Start the [library server](../examples/journey/server.mjs) with `node examples/journey/server.mjs`. In another terminal run the [catalog example](../examples/journey/quoted-fields.yaml).

```sh
miniperf run examples/journey/quoted-fields.yaml --output catalog-results --json
```

The response contains a field named `book.list`. The selector `$.book.list` would look for two nested fields. Brackets preserve the whole name. Both quote styles work in assertions and extracts.

```yaml
# Inside the first request, check one book and collect every catalog number.
assertJsonpath:
  - jsonpath: '$["book.list"][0]["in stock"]'
    expectedValue: true
extract:
  bookIds: "$['book.list'][*]['catalog number']"
```

The catalog returns one match, so `bookIds` is `[17]`. The next request uses `${bookIds.0}` to open `/books/17`. For a known position, `$["book.list"][0]["catalog number"]` returns the number directly.

Use `[*]` on arrays to collect matches in response order. For example, `$.orders[*].items[*].id` gathers IDs across orders. Missing fields are skipped. A JSON null counts as a match. If nothing matches, extraction fails unless you provide a fallback such as `{jsonpath: "$.orders[*].id", default: []}`. In an assertion, compare the whole list with `expectedValue: [17]`.

Use a plain destination name. Each user gets a separate list. By default a new iteration starts fresh. To keep the list for later visits, set `variablesLifetime: virtualUser`. Use `resetVariables: [bookIds]` to restore the declared default or remove the list. Keep private values out of URLs and shared variables. Generated API exports require a single public string and reject `[*]`.

Use a backslash before a matching quote or another backslash within a selector. Use YAML single quotes or a block scalar to preserve backslashes. For a literal template opener in a key, write `$${`. Object wildcards, filters, unions and recursive descent are unsupported.

## Carry a login between API and browser steps

To suppress automatic API cookies, set `headers: {Cookie: null}` at project, scenario, transaction or request scope, or remove the header in a hook. Removal covers redirects and browser cookie imports for this request. A more specific explicit value can override it. The jar still records response cookies for later requests. This applies to live compilation and replay.

Each user has an API cookie jar and a browser context. To let the browser reuse a login that returns a session cookie, add `cookieTransfer: to-browser` to that request. To call the API with the browser's current cookies, choose `from-browser`. For example, with a service that sets its session on POST and exposes the current account, use the following project.

```yaml
version: 1
scenarios:
  account:
    steps:
      - request:
          method: POST
          url: https://shop.example/login
          json: { username: alice, password: "${secret.PASSWORD}" }
          cookieTransfer: to-browser
      - go: https://shop.example/account
      - request:
          url: https://shop.example/api/account
          cookieTransfer: from-browser
          status: 200
```

After adapting the example, store `PASSWORD` with `miniperf secret set PASSWORD`. Choose `both` for both directions on one request. The browser snapshot applies only to that request chain. Transfer stops at cross-origin redirects. The API accepts exact-host cookies and excludes partitioned cookies. The setting does not copy local storage or authorization headers. Move those with explicit steps. To call the API with a token the page stored, save it and send it on the request. To open a page with a token the API returned, extract it and set it on the `go` step:

```yaml
version: 1
scenarios:
  account:
    steps:
      - go: https://shop.example/app
      - storeStorage: { area: local, key: auth }
        save: browserToken
        sensitive: true
      - request: { url: "https://shop.example/api/account", auth: { bearer: "${browserToken}" } }
      - request:
          url: https://shop.example/api/session
          extract: { apiToken: { jsonpath: "$.token", sensitive: true } }
      - go: https://shop.example/account
        headers: { Authorization: "Bearer ${apiToken}" }
```

Run it with `--trust-tools`, which `storeStorage` requires.

## Sign an HTTP request

Add `sign` to a built-in HTTP request when the service checks a signature. MiniPerf computes HMAC-SHA256 over the method, the path with its query, and the body exactly as sent, joined by line breaks. It writes the hex digest to `x-signature`, or to the header named in `header`.

```yaml
version: 1
scenarios:
  order:
    steps:
      - request:
          method: POST
          url: https://shop.example/api/orders
          json: { book: 17 }
          sign: { secret: "${secret.SIGNING_KEY}", header: x-shop-signature }
```

Each same-origin redirect is signed again. A redirect to another origin receives no signature. Multipart bodies cannot be signed. Browser, WebSocket, gRPC and native load driver requests do not support `sign`. Use a [request hook](#add-a-hook-to-every-http-request) for another signature scheme.

For an order test, extract the ID on the create request with `extract: {id: "$.id"}` and use `cookieTransfer: to-browser`. Open `/orders/${id}` on the same host and check the displayed order. If the page rotates the session cookie, add `cookieTransfer: from-browser` to the DELETE request. Otherwise the API can send the older cookie and get a 403. Use a teardown hook when you need cleanup after a failed page check.

A browser cookie can apply across ports on the same host. Check the cookie's host and path before following links to another service. Plain browser `headers` only apply to the first navigated origin. Use [header rules](#send-headers-to-selected-addresses) for other addresses. The [request hook](#add-a-hook-to-every-http-request) can replace or remove API headers without changing the browser's headers.

## Send headers to selected addresses

Use `headerRules` to send a header only where it belongs, such as a token for your API. Each key is an HTTP(S) origin with an optional path, and each value is a header mapping.

```yaml
config: {shop: "http://127.0.0.1:4000"}
headers: {X-Run: nightly}
headerRules:
  ${config.shop}/api:
    Authorization: "Bearer ${secret.TOKEN}"
  http://127.0.0.1:4001:
    X-Edge-Key: "${secret.EDGE_KEY}"
    X-Run: null
scenarios:
  buy:
    steps:
      - go: ${config.shop}/
      - request: {url: "${config.shop}/api/orders", status: 200}
```

The rules apply to browser navigations, page requests and built-in HTTP requests.

- A rule covers its path and everything below it. `/api` matches `/api/orders` and leaves `/apis` alone. Scheme, host and port must match exactly. Wildcards are not supported.
- Set rules on the project or a scenario. A rule overrides plain `headers` at the same level. Scenario settings override project settings, and transaction, step, request and hook values override both. Where several rules match, the later one wins. `null` removes a header.
- Redirects are checked again at each address. A value leaves a redirect only when a rule names the destination, so one origin's token never follows a redirect to another.
- Plain `headers` keep their existing reach. HTTP requests send them to the address you wrote, and browsers send them to the first navigated origin. Put credentials in a rule to keep them off other addresses.

Browsers follow redirects themselves. Chrome, Chromium and Edge apply rules to each redirect, except in cross-site frames and the first redirect of a window opened by the page. Plain headers stay on redirects until the chain leaves the first navigated origin. Firefox and WebKit block a redirected request that needs a rule or would lose a plain header, and fail the step. Open the destination directly there. WebSocket connections and native load drivers do not use header rules.

A service worker could answer or send a request without these headers. While browser headers apply, MiniPerf rejects service worker registration in the page and fails the step if a worker is already registered.

Where interception cannot be guaranteed, MiniPerf fails the step with a stated reason instead of sending the request without the header. If a service worker is already registered, the message reads "a service worker is already registered, so headers cannot reach its requests"; declare the headers on the project or scenario so they apply before the first page load. Firefox and WebKit block a redirected request that needs a rule or would lose a plain header; open the destination directly. In Chrome, Chromium and Edge, cross-site frames and the first redirect of a window opened by the page are outside interception, so navigate to those addresses with a `go` step.

Authentication moves between the API and the browser only as cookies, through `cookieTransfer`. Authorization headers, bearer tokens and local storage values never move on their own. Extract the token from the API response and send it with a header rule, or set it on a `go` step, as the earlier example shows.

## Choose browsers for a run

The [library browser project](../examples/journey/browsers.yaml) selects Firefox at the project level and a 720 × 800 viewport in the scenario. The scenario inherits Firefox. Use `browser.name` to switch one scenario to another browser or `browsers: [chromium, firefox]` on a scenario to run both. A command-line selection overrides the list for that run.

From the repository root, check the selected browsers before starting the fixture.

```sh
miniperf plan examples/journey/browsers.yaml --json
miniperf doctor examples/journey/browsers.yaml --browsers chromium,firefox
```

If either executable is missing, install the matching Playwright builds with the command that `doctor` prints, for example `npx playwright-core@1.59.1 install chromium firefox`. Keep the version: another Playwright release downloads browser revisions that this build does not start. Playwright verifies these downloads itself and honors `HTTPS_PROXY`, `PLAYWRIGHT_DOWNLOAD_HOST` and `PLAYWRIGHT_BROWSERS_PATH`. On Linux, `npx playwright-core@1.59.1 install-deps webkit` installs system libraries and needs root. On a distribution that this Playwright release does not list, such as Ubuntu 26.04, set `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64` for both the install and the run.

Start `node examples/journey/server.mjs` in a separate terminal and run the same project twice.

```sh
miniperf run examples/journey/browsers.yaml --json
miniperf run examples/journey/browsers.yaml --browsers chromium,firefox --json
```

Expect one completed iteration in the first run and two in the second. Each browser gets the configured number of users. Stop the fixture with Ctrl+C.

## Split users across browsers

Use one execution row per browser when the counts differ. Save this as `books.yaml`. The library fixture at port 41417 must be running.

```yaml
execution:
  # Three users total. Both rows use the same steps.
  - {scenario: library, browser: chrome, concurrency: 2}
  - {scenario: library, browser: firefox} # One user by default.
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      # Try the ID first, then the output element.
      - assertText:
          locators: [{by: id, value: status}, {by: css, value: output}]
          expected: Reserved
```

```sh
miniperf plan books.yaml --json
miniperf doctor books.yaml
miniperf run books.yaml --frozen
```

The plan lists two rows. A row selects one browser name and inherits the project and scenario options, including the viewport. Keep `--browsers` and scenario `browsers` out of this split. Each of those options assigns the same count to every browser. Use a reader that supports journey-project 1.19.0. Compile the full split once with `miniperf compile books.yaml` for AI steps. Changing a browser selection requires a new compilation. Changing the number of users alone keeps the same decisions. Live compilation accepts a single execution and browser.

Choose `chrome`, `chromium`, `firefox`, `webkit`, or `msedge`. The name `edge` selects `msedge`. Duplicate channels, Firefox mobile emulation, and CDP on non-Chromium engines fail during planning, before any steps run. For a remote Playwright session, use a `ws://` or `wss://` endpoint and omit local launch options. The plan checks compatibility offline. The runner verifies the browser version after connecting. WebKit does not certify Safari. `safari` is refused during planning with "Safari requires a WebDriver session"; MiniPerf has no WebDriver Safari path. A `--browser-endpoint` or `--browser-cdp` connection is one browser, so a scenario with several browsers fails during planning, before any connection opens.

When a browser times out during startup, check whether the message names a local launch or a remote connection. Verify the installed browser or the remote endpoint first. Set `browser.timeout` to a duration such as `30s` for a slow environment. This also changes the default action timeout.

## Manage browser sessions from Node

`BrowserSessionManager` from `@maxoperf/miniperf` leases a browser and hands out its endpoint. Point `browser.wsEndpoint` (or `browser.cdp` for an attached Chromium) at that endpoint to run a journey in it.

```js
import {BrowserSessionManager, downloadedSessionProvider} from '@maxoperf/miniperf';

const sessions = new BrowserSessionManager([downloadedSessionProvider()]);
const signal = new AbortController().signal;
console.log(await sessions.discover('downloaded', signal));
const session = await sessions.launch('downloaded', {browser: 'firefox', leaseMs: 600_000}, signal);
console.log(session.endpoint); // loopback only
await sessions.close(session.id);
```

`installedSessionProvider()` starts the Chrome or Edge on this machine. `downloadedSessionProvider()` starts Playwright builds and can `install` them. `attachedSessionProvider(browser, endpoint)` uses a browser someone else runs and leaves it running on close. A session launched by either of the first two supports `pause`, `takeover` and `resume`. Pause holds everything clients send, so their commands wait until `resume` and can time out if the pause outlasts their timeout. The browser and its pages keep running. Takeover holds clients the same way while you use the window, so it needs `headless: false`. An attached browser refuses both, because MiniPerf does not own its connections.

Each session reports `protocols`. A launched session speaks the Playwright protocol. Ask a Chrome, Edge or Chromium launch for `cdp: true` (`--cdp` on `browser serve`) to get a `cdpEndpoint` for `browser.cdp` as well. Pause holds both. The browser then also listens on a loopback debugging port that other local processes can find, so leave it off unless you need it. An attached HTTP endpoint speaks Chrome DevTools, and an attached WebSocket endpoint is taken to be a Playwright server. For a WebDriver client such as Selenium, ask a Chrome or Chromium launch for `webdriver: true` (`--webdriver` on `browser serve`). MiniPerf starts `chromedriver` from `MINIPERF_CHROMEDRIVER` or `PATH`, and the session returns `webdriver.endpoint` and the `webdriver.capabilities` to create a WebDriver session with, which attaches to the same browser. The driver must match the browser's major version. Pause holds WebDriver commands too. Edge needs `msedgedriver` named by the same variable. Firefox and WebKit sessions offer no WebDriver, and journeys themselves always run over Playwright. A requested `version` must match the browser exactly, and an attached browser refuses `version` and `headless`. MiniPerf ships no fleet or third-party provider. Implement `BrowserSessionProvider` to add one.

Anyone who reaches an endpoint controls that browser. Do not log it on a shared host or forward its port.

| `SessionError` code | Meaning | What to do |
| --- | --- | --- |
| `unsupported` | The provider cannot do this, or does not offer the browser | Check `report()` |
| `unavailable` | No such provider, or the browser is not installed | Run the install command in the message |
| `lease-expired` | The lease ended and the browser was closed | Launch a new session |
| `closed` | The session was closed | Launch a new session |
| `state` | The change is not allowed from the current state | Call `inspect` first |
| `unknown-session` | This manager never launched the ID | Use the ID returned by `launch` |

A journey whose session expires or closes fails with `browser disconnected`. Check its effects before retrying.

From a terminal, `miniperf browser list` shows the local browsers, `miniperf browser install firefox` downloads a Playwright build, and `miniperf browser serve chrome --lease 10m` prints the endpoint and keeps the browser open until the lease ends or you press Ctrl+C. Add `--version VERSION` to refuse any other browser version, or `--headed` to show the window. While it serves, type `inspect`, `pause`, `takeover`, `resume` or `close` and press Enter.

An MCP server started with `--allow-browser-debug` offers the same through `browser_session`. Its sessions close when the server stops.

## Capture a browser session

Add this top-level setting to the project and run with `--trust-tools --output out` after reviewing the project.

```yaml
browser:
  recording:
    har: true
    trace: true
    video: true
```

For video, install the Playwright encoder with `npx playwright-core@1.59.1 install ffmpeg`. `doctor` reports it as missing, and a run stops before the browser starts without it. Each session writes under `out/user-N/session-*/`. The HAR contains request methods, origins, paths, response status and timing data. It omits query strings, cookies, headers and bodies. Paths can still identify users. Traces, screenshots and video can contain sensitive page content. Keep those files private.

Use `- screenshot: receipt.png` for a named capture. Use `- download: { css: '#receipt', file: receipt.pdf }` to click and save the resulting file in the private session directory. The name is a plain file name, an existing file is never replaced and `save` receives the size in bytes. Downloads require **journey-project 1.20.0** and `--trust-tools`. Use `- upload: { css: 'input[type=file]', file: fixtures/receipt.txt }` to pick a file. File uploads require literal paths inside the YAML project directory. Recompile after changing a file. File actions and page scripts require `--trust-tools`.

## Run reviewed page scripts

Use a page script when a browser action needs the page’s JavaScript context. Start with [a five-step cart example](../examples/journey/page-script.yaml). It uses the initial blank tab in local Chrome. No server, provider or MaxoPerf account is required.

```sh
miniperf compile examples/journey/page-script.yaml --live --trust-tools --json
miniperf run examples/journey/page-script.yaml --frozen --trust-tools --json
```

Expect five steps, one completed iteration and zero failures. Both commands execute the scripts. Review the entire project before enabling `--trust-tools`. This permission also authorizes other trusted features in the project. Local permission does not grant hosted execution.

```yaml
- scriptEval:
    vars:
      read: [quantity]
      write: [quantity]
    code: |
      vars.quantity = Number(vars.quantity) + 1
      document.title = `Items ${vars.quantity}`
- storeEval:
    vars: {}
    expression: document.title
  save: summary
- assertEval:
    vars: {read: [summary]}
    expression: vars.summary === "Items 2"
```

With a `vars` mapping, the runner treats JavaScript as literal source. Pass values through `vars.name` instead of splicing values into code. An empty mapping gives the script no journey variables. Scripts without this mapping retain the earlier interpolation behavior during ordinary replay.

- `read` supplies only the named ordinary variables. The page can see their values. Keep credentials out of these lists. Accessing a missing value fails the step.
- `write` allows assignment and deletion. It grants no access to the previous value. Strings stay strings. Other JSON values become JSON text. Use `JSON.parse` to read structured data.
- `reset` allows `vars.reset("quantity")` to restore the current iteration’s starting value. With no arguments, `vars.reset()` restores all names on that list. A variable without a starting value becomes unset.
- A successful step commits changes for the current virtual user. With `variablesLifetime: virtualUser`, assignments and deletions persist until reset. A failed assertion discards variable changes. Browser side effects can still occur.

MaxoPerf exports static variable references for these three actions. Convert computed access such as `vars[key]` and embedded configuration placeholders to explicit names before export. Keep scripts separate from AI-generated actions. The MaxoPerf managed runner currently rejects projects requiring the browser script permission.

## Verify request headers and bodies on loopback

Send a JSON order and a plain text note to a local receiver. It returns 422 if the method, path, headers or body differ from the expected values. You need Node.js 22.12+, a POSIX shell and k6 on your PATH. Install the CLI with `npm install -g @maxoperf/miniperf`. You can also substitute `npx @maxoperf/miniperf` for `miniperf`. No provider or account is required.

Save this as `orders.yaml` in a new directory. Use synthetic values throughout. Generated files contain the literal headers and bodies.

```yaml
version: 1
headers: {X-Store: books}          # Project default for both requests
execution:
  - executor: http
    scenario: orders
    concurrency: 1
    iterations: 1
scenarios:
  orders:
    headers: {X-Desk: counter}     # Scenario default
    steps:
      - id: create
        request:
          method: POST
          url: http://127.0.0.1:8788/orders
          headers: {x-desk: web}   # Override only for this request
          json: {item: atlas, quantity: 2}
          status: 201
      - id: note
        request:
          method: PUT
          url: http://127.0.0.1:8788/orders/note
          body: "Gift wrap"        # Send text without JSON quotes
          status: 204
```

Header names match without regard to case. A request overrides its scenario, which overrides the project. Set a name to `null` to remove an inherited header.

- Use printable ASCII strings for header values. Request headers also accept finite numbers and booleans. Each scope and the merged result allow up to 128 headers and 32 KiB of names and values.
- For POST, PUT, PATCH or DELETE choose at most one of `json` and `body`. GET and HEAD take neither. JSON defaults to `application/json` and text to `text/plain;charset=UTF-8`. An explicit `Content-Type` takes precedence. Keep each serialized body within 32 KiB.
- Use public literal values only. The exporter rejects repeated names within a scope, interpolation, transport controls such as `Host` and credential headers such as `Authorization`.

Start the receiver in one terminal. It prints only the method, path and verdict.

```sh
node --input-type=module <<'JS'
import {createServer} from 'node:http';
import {text} from 'node:stream/consumers';

createServer(async (req, res) => {
  const body = await text(req);
  const desk = req.headers['x-desk'];
  const type = req.headers['content-type']?.split(';')[0];
  const create = req.method === 'POST' && req.url === '/orders'
    && desk === 'web' && type === 'application/json'
    && body === '{"item":"atlas","quantity":2}';
  const note = req.method === 'PUT' && req.url === '/orders/note'
    && desk === 'counter' && type === 'text/plain' && body === 'Gift wrap';
  const ok = req.headers['x-store'] === 'books' && (create || note);
  console.log(req.method, req.url, ok ? 'PASS' : 'FAIL');
  res.writeHead(ok ? (create ? 201 : 204) : 422).end();
}).listen(8788, '127.0.0.1');
JS
```

In a second terminal, review the target URLs and generated script before authorizing traffic. Choose a new output directory each time you compile.

```sh
miniperf plan orders.yaml --executor k6
miniperf compile orders.yaml --executor k6 --output orders-k6
cat orders-k6/main.js
miniperf run orders.yaml --executor k6 --allow-generated --json
```

For the SDK equivalent, run `npm install @maxoperf/miniperf` locally and save this as `orders.mjs`. Run `node orders.mjs` to send another pair of requests. The origin check runs before k6 starts.

```js
import {readFile} from 'node:fs/promises';
import {compileNativeApi, runNativeApi} from '@maxoperf/miniperf';

const yaml = await readFile('orders.yaml', 'utf8');
const {plan, summary} = compileNativeApi(yaml, 'k6');
if (summary.requests !== 2 || summary.runtimeCalls !== 0 ||
    plan.steps.some(step => new URL(step.url).origin !== 'http://127.0.0.1:8788')) {
  throw Error('Unexpected target or budget');
}
const result = await runNativeApi(yaml, 'k6', {
  signal: AbortSignal.timeout(30000), allowGenerated: true
});
console.log(result.observed);
if (!result.ok) process.exitCode = 1;
```

See [what native drivers support](native-api-parity.md). Without `timeoutMs`, a native run gets a deadline from its schedule: ramp-up, think time and a request timeout for every iteration, plus ten minutes. A shorter `timeoutMs` than the ramp-up and think time is refused before any request. At the deadline MiniPerf stops the engine, keeps the measured requests and fails the run. A managed worker drain stops it the same way. Requests still in flight at the stop are not recorded. A request that already has its response and waits for a runtime AI decision is recorded with the result of its other checks, and runtime AI decisions that the stop cancels stay in the receipts without failing a drained run. Cancelling with `signal` ends the engine at once.

Results are read while the engine runs. Gatling buffers its log, so its results arrive in batches. SIGTERM would lose that buffer, so MiniPerf creates `miniperf.stop` and the generated simulation stops itself. If Gatling is still running 10 seconds later, MiniPerf kills it and fails the run because results were lost.

Each run should report two requests and zero failures. Check for `POST /orders PASS` followed by `PUT /orders/note PASS` in the receiver terminal. Change the note to `No wrapping` and rerun to see the second check fail. Stop the receiver with Ctrl+C.

## Let runtime AI follow an API response

Ask a model which request to send next, then check its answer with exact rules. In an `executor: http` scenario a runtime step reads the preceding response. `ai.action` selects what it may do.

```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - request: {url: "http://127.0.0.1:8787/orders", status: 200}
      - ai:
          mode: runtime
          action: act
          instruction: Open the newest order
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET]
            calls: 1
      - ai: {mode: runtime, action: read, instruction: the order id}
        save: orderId
      - ai: {mode: runtime, instruction: The order is paid}
```

- `act` sends one request without a body. `type` sends your `input` as the body. The model never receives it, so allow a method other than GET and HEAD.
- `read` returns one string, number or boolean from the response. The model names a JSONPath and MiniPerf reads the value. Private and masked fields fail.
- `assert` is the default and sends nothing.

Review `allow` as you would a request. `origins` lists exact HTTP(S) origins without paths or wildcards. `methods` defaults to `[GET]`. `calls` limits the requests each virtual user may send from this step during the whole run, so count your iterations. `plan --explain` counts one decision per step and the run stops at 30 decisions.

MiniPerf never follows a redirect from a follow-up. Project headers without a `headerRules` scope stay on the origin of the previous response. Response text is untrusted and can only steer the choice within your lists. A denied choice fails the step with `RUNTIME_AI_REQUEST_DENIED` and sends nothing. A spent budget records `RUNTIME_AI_CALL_BUDGET_EXCEEDED`. Request bodies and responses are limited to 32 KiB.

Add `tools` to consult a project tool or MCP method before the decision, with the same grants and `--trust-tools` as [browser steps](#let-ai-consult-a-tool). Run with `--provider` or `--runtime-provider`. Frozen runs call the model for these declared steps only.

The k6, JMeter, Locust and Gatling drivers, both `driver:` journeys and `run --executor`, support `assert`, `act`, `type`, `read` and `tools` with the same `allow` lists and call budgets. Pass `--trust-tools` for tools. They differ from the built-in runner in these ways.

- `type` input is a public literal. It cannot use `${...}`.
- A value from `read` can only feed a later `query` on the same origin. After `act` or `type` with several allowed origins, it cannot be sent.
- Follow-ups use the project and scenario headers on the same origin. Report rows use the ID of the `act` or `type` step, or its generated ID in a journey.
- A refused choice stops the k6 or Gatling run, stops that user in JMeter, and records a failed result in Locust. None of them passes.
- The JMeter export keeps no cookies between requests, follow-ups included.

Managed and free evaluation support `assert` without tools. They reject the other actions.

`plan --explain` lists the destinations of each step offline. The [runnable order desk](../examples/http-runtime/shop.yaml) has a [local server](../examples/http-runtime/server.mjs).

```sh
node examples/http-runtime/server.mjs
```

In a second terminal, compile the first request without a model. Then run the frozen steps with your local model.

```sh
miniperf compile examples/http-runtime/shop.yaml
miniperf run examples/http-runtime/shop.yaml --frozen --runtime-provider local \
  --runtime-model local-model --runtime-endpoint http://127.0.0.1:1234/v1
```

## Compile HTTP steps into ordered requests

Decide the requests once, review them and replay them without a model. Add `ai.allow` to a compiled step of an `executor: http` scenario.

```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - ai:
          instruction: Create an order for Ada, then list the orders
          action: [request, request]
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET, POST]
          formInputs: {"#name": Ada}
```

```sh
miniperf compile orders.yaml --compile-provider local --compile-model local-model \
  --compile-endpoint http://127.0.0.1:1234/v1
miniperf run orders.yaml --frozen
```

- The provider receives the instruction and `allow`. It never receives responses. MiniPerf writes the ordered requests to the lock and sends nothing.
- Every URL needs an allowed origin and method, on compile and on replay. User information, fragments, variables and recognized secrets are rejected. Add `calls` to runtime steps only.
- `action` is optional. Use a list of `request` entries to require that count.
- `formInputs` sends each value once as a urlencoded field. `#name` names the field `name`. `data: synthetic` lets the provider propose fictional fields for your review.
- A literal instruction such as `GET http://127.0.0.1:8787/orders and expect 200` compiles without a provider.
- `--step`, `--until` and `--changed` compile part of the scenario, as for browser steps.
- `--live --allow-generated` sends each request while compiling and keeps no lock if one fails. It does not share response data, so `--share-page` is rejected.
- Requests use project headers, header rules and cookies like authored `request` steps. Redirects are not followed. A lock request without `followRedirects: false` is rejected as modified.
- [`project freeze`](#save-a-frozen-copy) writes the reviewed requests into the copy as plain `request` steps. The copy needs no lock or provider, so `ai.allow` no longer applies to it. This also turns `mode: compile-on-run` HTTP steps into a repeatable run.

## Compile a shared API flow with scoped guidance

Check two books with the same HTTP flow. These commands plan and compile offline. They make no requests to the bookstore or a model. Use Node.js 22.12+ with the MiniPerf CLI and the local `@maxoperf/miniperf` package installed.

In a new subdirectory of that project, save `stock.yaml`. Run all the commands below from this subdirectory. The caller supplies the item. The runtime assertion reads the response to the preceding request.

```yaml
parameters: {item: string}
directives: [Check the stock field]  # Applies to both callers
steps:
  - id: lookup
    request:
      method: GET
      url: "http://127.0.0.1:8787/books/${item}"
      status: 200
  - id: available
    mode: runtime
    ai: "Is ${item} available?"
```

Save `shelf.yaml` beside it. Each call gets its own ID and a different quantity rule.

```yaml
version: 1
directives: [Use only the response]
execution:
  - executor: http
    scenario: shelf
scenarios:
  shelf:
    directives: [Ignore preorders]
    steps:
      - id: single
        use: ./stock.yaml
        with: {item: atlas}
        directives: [Require one copy]  # Only for atlas
      - id: pair
        use: ./stock.yaml
        with: {item: guide}
        directives: [Require two copies]
```

```sh
miniperf plan shelf.yaml --executor k6
miniperf compile shelf.yaml --executor k6 --output shelf-k6
cat shelf-k6/reviewed.yaml
```

Expect two planned requests and two potential runtime decisions. Inspect `single.available` and `pair.available`. Each instruction includes project, scenario, flow and call guidance in that order. Step and AI directives, if present, come last before the question. Use guidance for response assertions. Keep HTTP request instructions free of directives.

To freeze the inputs, save `shelf.mjs`. The CLI reads current dependencies on each compile. Choose a fresh output directory for each export. The SDK can instead reuse a reviewed copy of the root YAML and its dependency pins. Only `expandNativeApi` resolves flow files. Pass the resulting YAML to `compileNativeApi`.

```js
import {readFile, writeFile} from 'node:fs/promises';
import {compileNativeApi, expandNativeApi} from '@maxoperf/miniperf';

const read = file => readFile(file, 'utf8');
if (process.argv[2] === 'capture') {
  const source = await read('shelf.yaml');
  const {yaml, pins} = expandNativeApi(source, process.cwd());
  if (yaml !== await read('shelf-k6/reviewed.yaml')) throw Error('Review changed inputs');
  await writeFile('snapshot.json', JSON.stringify({source, pins}, null, 2), {flag: 'wx'});
}
const {source, pins} = JSON.parse(await read('snapshot.json'));
const {yaml} = expandNativeApi(source, process.cwd(), {pins, frozen: true});
const {steps} = compileNativeApi(yaml, 'k6');
for (const step of steps) console.log(step.stepId, step.instruction);
```

```sh
node shelf.mjs capture
node shelf.mjs
```

Edit `stock.yaml` and run `node shelf.mjs` again. The questions stay unchanged. Frozen expansion rejects missing pins and mismatched digests. Protect `snapshot.json` as source code. It contains the file contents, and anyone who can edit it can replace both the content and its digest.

## Extract with a regex, XPath, CSS selector or cookie

`request.extract` accepts these selectors next to JSONPath, headers, forms and text fields:

```yaml
extract:
  nonce: {regex: 'nonce="(\w+)"'}               # template: '$1$', subject: body, headers, http-code or url
  sku: {xpath: '//item/@sku', match-no: 2}
  csrf: {css: 'input[name=csrf]', attribute: value}
  sid: {cookie: sid}                             # set by this request or one of its redirects
```

`match-no` starts at 1, and 0 picks a random match. A miss fails the request unless the selector has a `default`.

The keys `extract-regexp`, `extract-xpath` and `extract-css-jquery` keep the JMeter behavior. A miss stores `NOT_FOUND` or the `default` string. A negative `match-no` also stores `name_1`, `name_2` and `name_matchNr`. The default `match-no` is 1 for a regex, -1 for XPath and 0 for CSS. Extractor `scope`, XML validation and the tolerant parser are not supported.

Regex patterns use JavaScript syntax with an optional leading `(?ims)` group. These three selector types read at most 1 MiB and stop after one second. XML namespaces declared on the root element can be used as prefixes. Set `use-namespaces: true` to keep the default namespace.

### Keep extracted credentials private

Cookie values, and values whose variable, header or field name looks like a credential, are masked in failure messages and runtime AI inputs. Set `sensitive: true` to mask any other value, or `sensitive: false` to opt out. Values under four characters are masked only with `sensitive: true`. When a `call` step receives a sensitive value, its result is treated as sensitive too. Add `sensitive: true` to a step or hook that uses `save` to mark its result, for example `{read: "#code", save: code, sensitive: true}`. Marks follow values that workers publish or push through [shared operations](#share-a-queue-across-two-local-workers).

In a browser step, runtime AI gets a screenshot and element names. MiniPerf blacks out the page text that holds a masked value, including text split across elements, and redacts element names that contain it. It cannot find a value drawn in an image, canvas or video, added by CSS, shown in a different format or placed in a closed shadow root. Mark such elements with `data-runtime-ai-redact`. Secret and environment values under four characters are not blacked out unless you mark them with `sensitive: true`.


## Pin the engine version

Add `driverVersion` at the top of a native API project (or `driver-version`) to require an exact k6, JMeter, Locust or Gatling version:

```yaml
version: 1
driverVersion: "0.54.0"
```

MiniPerf reads the installed version before any traffic, on every worker shard. A different or unreadable version fails the run. For Gatling the version is the one MiniPerf writes into the build. `compile --executor` and portable exports refuse a pinned project, because written native files do not check the pin. `plan` and `run` accept it.

## Give each native API user its own data

Declare `datasets` to bind CSV or inline rows into query parameters of a k6, JMeter, Locust or Gatling run. Add `rampUp` to stagger user starts. Save this as `catalog.yaml`, with `items.csv` beside it holding a `sku` header and four rows. Check it offline with `miniperf plan catalog.yaml --executor k6`.

```yaml
version: 1
datasets:
  items:
    file: items.csv
    allocation: unique-per-iteration  # Default: unique-per-user
execution:
  - {executor: http, scenario: shop, concurrency: 2, iterations: 2, rampUp: 4s}
scenarios:
  shop:
    steps:
      - request:
          url: http://127.0.0.1:8787/lookup
          status: 200
          query:
            sku: '${items.sku}'
```

Planning fails when the rows run out. Set `exhaustion: reuse` to start again from the first row. Row values are copied into the generated files, so use public test data only. `rampUp` lasts at most one hour, and JMeter requires whole seconds. Portable load projects and managed native drivers reject datasets. Portable projects also reject `rampUp`.

The SDK can cap how many runtime assertions call your provider at once. Pass `concurrency` and, optionally, `queueLimit` in the `runtime` options of `runNativeApi`. Waiting counts against the decision deadline and appears as `queueMs` on each receipt. A full queue records `RUNTIME_AI_OVERLOADED` and the run fails. Each receipt also reports `aiMs` (model time), `totalMs` (end to end inside the bridge) and `decisions` (model calls, which is the cost unit).

Pass `sampleRate` (0 to 1, exclusive of 0) to evaluate only a share of assertion decisions. The choice depends on the user, iteration and step, so a replay samples the same checks. Only an engine plugin that sends `X-MiniPerf-Skippable: 1` can be skipped. It receives `{"outcome":"skipped"}`, the receipt records `RUNTIME_AI_SAMPLED_OUT` and `runtime.skipped` counts it. A skipped check is never a pass. Act, type and tool steps are always evaluated, and an engine that did not declare support is evaluated in full. Pass `dedupe: true` to reuse a settled passed or failed assertion for identical status and body of the same step. A reused decision makes no provider call, spends no budget and carries `deduplicated: true`. An operational failure or uncertain decision is never reused.

## Write sentences and let compile link the responses

Describe the requests in plain sentences. Name each URL and the status you expect. No ids, `allow` block or recordings are needed. A sentence that names a URL permits that origin, GET and the write method its verb states (create, submit or POST allow POST).

```yaml
version: 1
execution: [{executor: http, scenario: shop, concurrency: 100, rampUp: 1m}]
scenarios:
  shop:
    steps:
      - ai: Create an order at http://127.0.0.1:8787/orders and expect 201
      - ai: Check that order at http://127.0.0.1:8787/orders/lookup and expect 200
      - ai: {mode: runtime, instruction: The order is paid}
```

```sh
node examples/api-load/server.mjs   # in another terminal
miniperf compile examples/api-load/shop.yaml --compile-provider codex
miniperf run examples/api-load/shop.yaml --frozen
```

Compile writes `shop.lock.yaml` with one request per sentence, taking the status from "expect 201". When a request needs a value an earlier response returned, compile finds it on the first run:

1. It sends the compiled requests to the origins your sentences name, in order. A request that fails with an unexpected status, such as a 400 saying `missing query parameter ref`, goes to the compile provider with that error and the earlier responses. The provider names the parameter and the response field that fills it.
2. It sends the whole sequence a second time with the proposed link.
3. The rule-based detector keeps the link only when the value is a unique public string that differs between the two runs and was returned by an earlier same-origin request. Anything else is not linked, and compile prints a warning naming the step.

```text
Compiled 3 steps
Sent 5 probe requests to the origins your sentences name to link responses
Linked steps[0] → steps[1]: $.orders[0].id → query ref
```

The lock records the link on the requests themselves (`extract` on the producer, `query: {ref: '${orders}'}` on the consumer), so the frozen run sends a fresh id each iteration. Probing sends real GET and POST requests, at most two passes plus one retry per linked step. Nothing else leaves the machine except the redacted evidence sent to your compile provider. A step that is not GET or POST, or sends form data, is not probed.

- `--correlate` (no value) forces this on a project whose lock is already compiled. `--no-correlate` turns it off, and compile then never contacts the target.
- `--correlate visits.json` links from recordings you supply instead of probing. Each visit is an array of `{id, url, status, body}` in step order. Use the compiled step id (`steps[0]`, `steps[1]`) or the default `step-1`, `step-2`.
- `--save-recordings FILE` keeps the recordings compile made, in that same format. The path is claimed before anything is probed, so an existing file fails at once. The saved file replaces values under keys that look like credentials (`token`, `secret`, `password`, `authorization`, `cookie`, `session`, `api-key`) with `[redacted]`. The link evidence used while compiling is not redacted, so links through such fields need a recording you edit yourself.
- Before sending, compile prints to standard error each method and address it will probe, for example `Probing POST http://127.0.0.1:8787/orders and GET http://127.0.0.1:8787/lookup to link responses. Skip with --no-correlate.` It never probes an address that resolves to link-local or cloud metadata space (169.254.0.0/16, `fe80::/10`, `fd00:ec2::254`, `metadata.google.internal`) and never follows redirects. Response bodies over 32768 bytes are dropped as they stream.
- To review a link before accepting it, use `miniperf plan` and `compile --approve-correlation` in the next section on explicit `request` steps.
- The lock's `outputHash` covers each request but not its links, so review the links in `git diff shop.lock.yaml`.

## Correlate a string inside a JSON array

Native API exports can reuse a response string in a later same-origin query. Use an explicit rule when the response shape is known. Save this as `orders.yaml` and check it offline with `miniperf plan orders.yaml --executor k6`.

```yaml
version: 1
execution:
  - {executor: http, scenario: shop}
scenarios:
  shop:
    steps:
      - id: reserve
        request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
          extract:
            order: '$.orders[0].id'  # First order in this response
      - id: lookup
        request:
          url: http://127.0.0.1:8787/lookup
          query:
            ref: '${order}'  # Send the current ID as ref
          status: 200
```

Prefer `extract` and `query` for new tests. Native API export also accepts `request.extract-jsonpath` (or `request.extractJsonpath`) and `request.params`. These spellings support the same JSON paths and variable references.

- To combine nonempty maps, use distinct names. MiniPerf reads `extract-jsonpath` before `extract` and `params` before `query`, regardless of YAML order. Choose one spelling of `extract-jsonpath`.
- Use plain strings for JSON paths and unique variable names. For a public response header, use `extract` with a `header` mapping.
- Use whole variable references from earlier requests on the same origin. Keep fixed parameters in the URL. Query names must be unique across both maps and the URL, ignoring case.

Start at `$` and use 1–16 segments. Each public identifier or array index counts once. Indexes are zero-based integers from 0 to 65535 without leading zeros. For a root array, `$[1][0].sku` selects the second group, then its first item, then the string field `sku`. Use fixed positions only when the service guarantees ordering. An absent index or a non-string value fails extraction.

For automatic discovery, copy `orders.yaml` to `unbound.yaml` and remove the entire `extract` and `query` blocks. Explicit bindings take precedence. Record 2–16 complete visits to the same endpoints. Save a JSON array of visits in `visits.json`. Each visit is an ordered array of objects with `id`, full `url`, numeric `status` and response `body` as a string. Keep these files private.

For JSON, discovery considers public paths up to 128 characters and nonempty string values up to 1,024 characters. The string at the same path must match the later query value on every visit and change across visits. Check the producer, index, consumer and parameter before approving. If several paths match, compare another visit where their values differ. A candidate marked `ambiguous` has several matching producers. The review lists the rivals in `alternatives` (producer and path, never a value) and a SHA-256 `evidence` hash of the values seen across visits. Approving an ambiguous candidate fails unless you also pass `--accept-ambiguous`; explicit extract rules always win.

```sh
miniperf plan unbound.yaml --correlate visits.json --output order-review.json
# Only if choice 1 maps reserve → $.orders[0].id → lookup → ref
miniperf compile unbound.yaml --correlate visits.json --approve-correlation order-review.json \
  --accept-correlation 1 --output order-review
cat order-review/api.yaml
miniperf plan order-review/api.yaml --executor k6
```

The approved YAML reads a fresh ID on each iteration. Keep the generated `correlation.lock.json` with that file. The lock records, for each approval, the producer, extractor, variable, consumer, parameter, scope and confidence, plus its `evidence` hash, rival producers and SHA-256 hashes of the source, the recordings and the approved YAML. Approval writes a reviewed copy of the source, so it refuses a project that uses flows, directives or dataset files; inline them first. Repeat discovery and approval if the inputs change.

## Reuse a public response header and a JSON value

Save `receipt.yaml`. The first request returns an order ID in `X-Order-Id` and a line ID in the JSON body. The second sends both as query parameters on the same origin.

```yaml
version: 1
execution:
  - {executor: http, scenario: receipt}
scenarios:
  receipt:
    steps:
      - id: issue
        request:
          method: POST
          url: http://127.0.0.1:8789/issue
          status: 201
          extract:
            order: {header: X-Order-Id}  # Read one public response header
            line: '$.lines[0].id'        # Read the first line from JSON
      - id: verify
        request:
          url: http://127.0.0.1:8789/verify
          query:
            ref: '${order}'
            item: '${line}'
          status: 200
```

Use `request.extract` for header mappings. Only public `X-…-Id` names qualify. Between `X-` and `-Id`, use one to three hyphen-separated segments of 1–31 ASCII letters or digits, each starting with a letter. Names match case-insensitively. The response must contain exactly one matching value of 1–4096 visible ASCII bytes without spaces or commas. Missing or duplicate values stop the dependent request. Sensitive names are rejected. Never put secrets in these fields or query strings.

Compile offline to fresh directories. Each pair uses the same extraction rules.

```sh
for engine in k6 jmeter locust gatling; do
  miniperf compile receipt.yaml --executor "$engine" --output "native-$engine"
  miniperf compile receipt.yaml --executor "$engine" --portable --output "load-$engine"
done
```

For discovery, copy `receipt.yaml` to `discover.yaml` and remove both the `extract` and `query` blocks. The optional `responseHeaders` field on a recording row maps public header names to strings. Record each name once, without case variants. For example, record only `responseHeaders: {"X-Order-Id": ref}` on the `issue` row, where `ref` is the actual response value. Save 2–16 visits with rotating values in `receipts.json`.

```sh
miniperf plan discover.yaml --correlate receipts.json --output receipts-review.json
```

Review `header:x-order-id` → `ref` and `$.lines[0].id` → `item`. The prefix `header:` appears in the candidate path. Keep the `{header: X-Order-Id}` mapping in YAML.

## Reuse a redirect parameter without following the redirect

Save `redirect.yaml`. The POST must return 303. Extract only the case-sensitive `orderId` query parameter from its `Location` header and send it as `ref` to the explicit lookup URL. No request goes to the redirect destination.

```yaml
version: 1
execution:
  - {executor: http, scenario: checkout}
scenarios:
  checkout:
    steps:
      - id: create
        request:
          method: POST
          url: http://127.0.0.1:8790/create
          status: 303
          extract:
            order: {location: orderId}
      - id: lookup
        request:
          url: http://127.0.0.1:8790/lookup
          query:
            ref: '${order}'        # MiniPerf encodes the decoded value once
          status: 200
```

Save this as `redirect.mjs` and start `node redirect.mjs` in a fresh directory. It records two real visits. The service accepts each ID once and returns 404 for the redirect path.

```js
import {createServer} from 'node:http';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {writeFile} from 'node:fs/promises';

const base = 'http://127.0.0.1:8790';
const issued = new Set();
const server = createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/create') {
    const id = 'book+' + randomUUID();
    issued.add(id);
    return res.writeHead(303, {Location: '/done?orderId=' + encodeURIComponent(id)}).end();
  }
  const url = new URL(req.url, base);
  const ok = url.pathname === '/lookup' && issued.delete(url.searchParams.get('ref'));
  res.writeHead(ok ? 200 : 404).end();
}).listen(8790, '127.0.0.1');
await once(server, 'listening');

const visits = [];
for (let i = 0; i < 2; i++) {
  const first = await fetch(base + '/create', {method: 'POST', redirect: 'manual'});
  const Location = first.headers.get('location');
  if (first.status !== 303 || !Location) throw Error('Expected a redirect');
  const ref = new URL(Location, base).searchParams.get('orderId');
  const last = await fetch(base + '/lookup?' + new URLSearchParams({ref}), {redirect: 'error'});
  if (!last.ok) throw Error('Lookup failed');
  visits.push([
    {id: 'create', url: first.url, status: first.status, body: await first.text(), responseHeaders: {Location}},
    {id: 'lookup', url: last.url, status: last.status, body: await last.text()}
  ]);
}
await writeFile('redirects.json', JSON.stringify(visits), {mode: 0o600, flag: 'wx'});
console.log('Ready for replay');
```

In another terminal, run the journey. For discovery, copy `redirect.yaml` to `redirect-source.yaml` and remove the entire `extract` and `query` blocks. The `location` selector disables automatic navigation. If you also run the unbound source as an ordinary HTTP journey, set `followRedirects: false` on the producer to retain its direct response. Compare the recorded `responseHeaders.Location` with the later query on every visit.

```sh
miniperf run redirect.yaml --json
miniperf plan redirect-source.yaml --correlate redirects.json --output redirect-review.json
```

Proceed only if choice 1 maps `create` → `location:orderId` → `lookup` → `ref`. Review the generated YAML before replay. Stop the service with Ctrl+C afterward.

```sh
miniperf compile redirect-source.yaml --correlate redirects.json \
  --approve-correlation redirect-review.json --accept-correlation 1 --output approved-redirect
cat approved-redirect/api.yaml
miniperf run approved-redirect/api.yaml --executor k6 --allow-generated
```

**If extraction fails, check the direct status and header.** Use 301, 302, 303, 307 or 308 and exactly one `Location` with 1–4096 visible ASCII bytes. Relative paths, query-only references and absolute URLs must resolve to the original scheme, host and effective port. Network paths starting with `//`, credentials, raw commas, fragments and backslashes fail validation.

Use 1–128 `name=value` pairs separated by `&`. Names must be unique ignoring case, start with an ASCII letter or underscore and contain up to 64 ASCII letters, digits or underscores. Select only public fields. The selector accepts just the parameter name. Every decoded value must contain 1–4096 printable ASCII bytes. A literal `+` decodes to a space, so encode a plus sign as `%2B`. Missing fields, malformed escapes and duplicate names stop the dependent request. Never record private redirects.

## Read form and plain text response fields

Under `request.extract`, use `order: {form: orderId}` on the first response and `book: {text: sku}` on the second. A later same-origin request can send both using `query: {ref: '${order}', item: '${book}'}`. These selectors read response fields. They do not parse HTML forms or accept regular expressions.

| Selector | Required response Content-Type | Value handling |
| --- | --- | --- |
| `{form: orderId}` | `application/x-www-form-urlencoded` | Split on `&`. Decode percent escapes once and read `+` as space. Encode a literal plus as `%2B`. |
| `{text: sku}` | `text/plain` | Split on LF or CRLF. One final newline is allowed. Spaces, `+`, `%` and `&` stay literal. |

Require a single matching `Content-Type`, ignoring case and parameters such as `charset`. Each body holds 1–128 `name=value` pairs in at most 32 KiB of ASCII. The first `=` separates the name from its value.

- Names match case exactly but must be unique ignoring case. Use 1–64 ASCII letters, digits or underscores, starting with a letter or underscore.
- Values must contain 1–4096 printable ASCII bytes after decoding. A malformed pair, blank line or missing selected field stops the dependent request. Keep credentials and personal data out of recordings and query strings.

For discovery, include `Content-Type` in each recording row’s `responseHeaders` map. Compare at least two visits with rotating values. Check the candidate paths `form:orderId` and `text:sku` against their destination parameters before approving either mapping.

## Preserve repeated query parameters

For a built-in HTTP request, use a map such as `params: {page: 2, draft: false}` for unique names. Use an ordered list of pairs when the server needs repeated names or a specific order.

```yaml
- request:
    url: http://127.0.0.1:41419/articles?lang=en
    query:
      - [tag, "full text"]
      - ["10", first] # Quote numeric names and keep 10 before 2.
      - ["2", second]
      - [tag, "C++"] # Send a second tag.
    status: 200
```

The server receives `/articles?lang=en&tag=full+text&10=first&2=second&tag=C%2B%2B`. Supply raw values so MiniPerf encodes them once. Both `query` and `params` accept either form. Keep repeated names in one list. Pair names must be static strings. Values can use variables. To see the order on the wire, start this echo server in a second terminal before running the request. Stop it with Ctrl+C.

```sh
node -e "require('node:http').createServer((req,res)=>{console.log(req.url);res.end(req.url)}).listen(41419,'127.0.0.1')"
```

### Branch, repeat, upload and clean up in a native HTTP plan

A native plan (`compile --executor`) accepts these on top of ordered requests. MiniPerf flattens each block into ordered steps before it writes any engine file, so every step keeps one label that maps back to the YAML in `source-map.json`.

```yaml
scenarios:
  admin:
    steps:
      - id: me
        request: {url: https://shop.example/me, status: 200, extract: {role: $.role}}
      - if: {var: role, equals: admin}
        then:
          - request: {url: https://shop.example/admin, status: 200}
        else:
          - request: {url: https://shop.example/home, status: 200}
      - repeat: 3
        do:
          - request: {url: https://shop.example/ping, status: 200}
      - request:
          url: https://shop.example/upload
          method: POST
          status: 201
          upload: {field: report, filename: report.txt, contentType: text/plain, content: "ok"}
      - request: {url: https://shop.example/session, method: DELETE, status: 200, cleanup: true}
```

- `if` reads a variable an earlier step extracted. `then` runs when it equals the literal and `else` when it does not. A step inside a block cannot extract, and a block holds plain request steps only.
- `repeat` takes 1 to 20 copies. The copies are numbered `step-N.M.r1`, `r2` and so on.
- `retry` uses the journey keys `attempts` (2 to 5 sends in total), `delayMs` and `statuses`. It applies to a bodyless GET or HEAD.
- `upload` sends one multipart part of at most 32 KiB of literal content.
- `cleanup: true` steps come last. They run even after an earlier step failed, and the run still fails.
- k6, JMeter, Locust and Gatling write `if`, `retry`, `upload`, `cleanup` and `repeat`. Portable projects reject them before any request, naming the step. Only k6 accepts them beside runtime assertions.

Selective recompile applies to request intents (`ai: {action: request, instruction: "GET https://… and expect 200"}`). `compile --executor … --compile-provider …` writes `<project>.intent-lock.json` beside the project with one content hash per step. A later compile asks the provider only about steps whose instruction changed, so a changed target invalidates just that step and hand-written requests stay as you wrote them. Add `--only STEP` (repeatable) to recompile exactly those steps. `--frozen` replays from the lock, fails on a missing or changed step and never contacts a provider.

## Retry a busy HTTP endpoint

Use [retry.yaml](../examples/journey/retry.yaml) with the [local library server](../examples/journey/server.mjs). Start the server with `node examples/journey/server.mjs`, then run `miniperf run examples/journey/retry.yaml --output retry-results --json`. A healthy server returns 200 immediately. To test recovery, use a fixture that returns 503 once and then 200.

```yaml
- request:
    url: http://127.0.0.1:41417/record
    status: 200
    retry:
      attempts: 3
      delayMs: 200
      statuses: [429, 502, 503, 504]
  save: reply  # Optional. Add to retry.yaml to read reply.attempts in a later step.
```

By default MiniPerf sends a request once. This policy allows **three attempts total** for a bodyless GET or HEAD. Choose 2–5 attempts, a delay of 1–60000 milliseconds and one or more distinct statuses from the list above. The editor uses journey schema 1.9.0. You can also spell `delayMs` as `delay-ms`. Pick one spelling per policy.

Only enable retries when repeating the read is safe. Budget for the extra traffic on every virtual user, including during live compilation. MiniPerf retries the current URL after a redirect. It waits at least the configured delay and honors a longer valid `Retry-After` up to 60 seconds. A malformed or longer server delay ends retries. One request timeout covers the whole operation. Cancellation interrupts the wait. Network errors, failed assertions and writes never trigger another attempt.

The request hooks and `elapsedMs` cover the whole operation, including waits. MiniPerf checks assertions and extracts values from the final response. A retryable status can repeat even if you expected that status. Remove the policy when testing the first response. With a retry policy, read `reply.attempts` or inspect `step.response.attempts` in the after-request hook to count attempts. Redirects do not increase that count.

### Measure HTTP header latency

Open `retry-results/maxoperf-kpis.ldjson` and find a row with `sample_kind` set to `request`. Each logical request adds up the time from dispatch to response headers across redirects and retries. The SDK exposes that sum as `latencyMs`. The saved row reports its mean in milliseconds as `Latency` and in seconds as `avg_lt`. Retry delays, reading the final body, cookie transfer, assertions and AI evaluation are outside this measurement.

Step and transaction response times leave out AI inference and AI tool time. When a step spends that time, the artifact directory also holds `wall-times.ldjson`. Each line pairs `elapsedMs` with `wallMs` for one step or transaction.

If a connection fails before the final headers arrive, the sample has no latency. A failed assertion after a response keeps its measured latency. The writer omits the mean when any sample in that row lacks a measurement. Check response codes and errors before comparing runs.

To estimate transfer time, subtract the header latency from `elapsedMs` for the same sample. The remainder covers reading the final body, retry delays, hooks, assertions and extraction, so use a request with no retries or hooks when you want body transfer alone. MiniPerf records no separate transfer-duration field, which keeps the KPI row and public schema unchanged.

## Add a hook to every HTTP request

Declare a tool once and save its return value in `step.headers`. The runner merges those headers after resolving the request and authentication. A null value removes a header. Review the project before using `--trust-tools`.

```yaml
tools:
  policy: ./policy.mjs
hooks:
  beforeRequest:
    - call: policy.headers
      save: step.headers
scenarios:
  catalog:
    steps:
      - request: { url: "http://127.0.0.1:41417/api/books", status: 200 }
```

Save this as `policy.mjs` next to the YAML and start the library fixture from the first example.

```js
export function headers(args, {user, run, hook, signal}) {
  signal.throwIfAborted();
  return { "X-Reader": String(user.id), "X-Run": run.id, "X-Debug": null };
}
```

A successful request exposes `step.response.status` to `afterRequest`. Request timings exclude these hooks. Use a project hook pair such as `beforeUser` and `afterUser` around any of the following phases.

| Phase | When it runs |
| --- | --- |
| Run | Once around all local users |
| User, Iteration | Around each admitted user and iteration |
| Transaction, Step | Around a transaction and each executable leaf |
| Loop, LoopItem | Around the whole loop and each visited item |
| Branch | Around the predicate and its chosen body |
| Request | Around an API request including its redirects |
| Browser | Around the first browser launch for a user |
| Tool, Decision | Around a direct tool step or runtime AI evaluation |
| Worker | Once around the users of this process, inside Run |
| Scenario | Around each scenario iteration, inside Iteration |
| Navigation | Around `go`, `back`, `forward` and `reload` browser steps |
| Inference | Around each model call of a runtime AI step, inside Decision |

Each row has a `before` and `after` event, such as `beforeScenario`. Two more project events have no pair. `onSkip` runs when MiniPerf passes over an untaken `if` branch that has steps, or an empty loop. `onRetry` runs after the retry delay and before the next attempt of a request with a `retry` policy. Read `${step.retry.status}` and `${step.retry.attempt}` there. Header changes made in `onRetry` don't alter the request being retried, and its time counts toward the request. These events and the Worker, Scenario, Navigation and Inference phases require **journey-project 1.20.0**.

Project hooks don't cover the host phases. Plugin hooks passed through the SDK `plugins` option of `runJourney` or `compileJourney` also get `before` and `after` events for these.

| Plugin phase | When it runs |
| --- | --- |
| Load, Validate, Resolve | Around reading the project, checking its bindings and preparing its datasets. Validate and Resolve run for `runJourney` only |
| Compile, Line | Around compilation and each AI instruction in it |
| Question | Around each answer to a live compilation question |
| Session, Page | Session spans a user's browser from launch to close. Page wraps the first page and each `openWindow` |
| Sample, Aggregate | Around writing each sample and finalizing the result files |
| Report, Export | Around building the run report and closing the outcome and exchange files. Native HTTP drivers emit no Report |

A failed `before` hook never stops a sample, result or export file from being written. The run still fails. Request hooks cover the response: `afterRequest` runs once it has arrived.

Project `after` hooks run during cleanup even if work fails. Scenario, transaction, loop, branch and leaf `hooks` accept `before`, `after`, `onFailure`, `onCancel` and `teardown`. Scenario `after` runs on every exit. Leaf, transaction, loop and branch `after` run on success. Use `teardown` for unconditional cleanup. Project `onFailure`, `onCancel` and `teardown` apply once to the whole run. Hook calls run in declaration order. Cancellation gives each cleanup list a fresh registry with a five-second deadline. Keep cleanup idempotent and avoid relying on an open browser after cancellation.

## Prepare each loop item

The [loop example](../examples/journey/loop-hooks.yaml) uses a [plain JavaScript function](../examples/journey/catalog.mjs) to build a URL before evaluating each branch. It checks both generated URLs without sending a request. Run these commands from the repository root.

```sh
miniperf compile examples/journey/loop-hooks.yaml
miniperf run examples/journey/loop-hooks.yaml --frozen --trust-tools --json
```

Choose the scope based on when you need the data.

- Put `before` and `after` on a `repeat` or `for-each` block for setup and successful completion of the whole loop. They run even for an empty loop.
- Put `beforeEach` on the loop to read the current item, index or counter after MiniPerf binds it. Use `save` to make the return value available to the body.
- Put `afterEach` on the loop to clean up every entered item, including one whose setup failed or whose body was cancelled. An empty loop never enters an item. Inner loops restore the outer bindings before the outer cleanup runs.
- Put `hooks` on an `if` block to wrap evaluation and the selected body. Put hooks on a leaf in `then` or `else` for work specific to that path.

For each item, project `beforeLoopItem` runs first, followed by local `beforeEach`, the body, local `afterEach` and project `afterLoopItem`. If the body fails, item cleanup precedes the enclosing loop's `onFailure` and `teardown`. Cancellation selects `onCancel`. Project `beforeStep` and `afterStep` still count executable leaves only. These are execution hooks. Live compilation currently refuses projects with hooks.

## Package a TypeScript hook and step

The SDK scaffold exports two named functions alongside its default executor plugin. The [SDK example](../examples/journey/sdk-hooks.yaml) calls `measured.bookKey` in a loop hook, saves its return value and calls `measured.checkBook` in the body. The second function checks that the key belongs to the current user and book.

From a project with matching builds of the CLI and SDK installed, create the example package in a new directory. Inspect `measured-plugin/src/index.ts` before installing the tarball.

```sh
miniperf sdk scaffold measured-plugin --typescript
(cd measured-plugin && npm install && npm pack)
npm install ./measured-plugin/measured-plugin-0.1.0.tgz
cp node_modules/@maxoperf/miniperf/examples/journey/sdk-hooks.yaml books.yaml
miniperf compile books.yaml
miniperf run books.yaml --frozen --trust-tools --json
```

Expect one completed iteration with both assertions passing. Replacing the installed entry file or package manifest invalidates the lock. Keep your package manager lock and review the whole installed dependency tree. An older import-only package may need a default export condition pointing to the same compiled ESM file so the compiler can resolve its entry.

Use `JourneyTool<Input, Output>` for editor feedback. The host passes arguments as the first parameter and `JourneyToolContext` as the second. Validate values at runtime, check `signal` before effects and narrow optional fields for each caller. A run hook can execute outside any virtual user. The SDK supplies types and does not sandbox local code.

## Move a project between local workspaces

From the repository root, review the exact files and binding names first.

```sh
miniperf project pack examples/journey/miniperf.yaml --json
```

Check the source, referenced data and tools before sharing. Supply the reviewed digest in place of REVISION. The second pack checks that the bytes still match. Inspect and compare the bundle before you unpack it into a new directory.

```sh
miniperf project pack examples/journey/miniperf.yaml --output library.json --revision REVISION
miniperf project inspect library.json
miniperf project diff library.json examples/journey/miniperf.yaml
miniperf project unpack library.json --output other-workspace --revision REVISION
miniperf plan other-workspace/miniperf.yaml
```

The [SDK example](../examples/journey/exchange.mjs) performs the same round trip. Run it with the YAML path alone to preview. Pass an existing output directory and reviewed revision as the next two arguments to write the bundle and another workspace.

The manifest includes referenced project files and an existing compilation lock. The bundle preserves comments and binary files using base64. It is readable by anyone holding the file. A digest detects byte changes but cannot identify its publisher. Review the code before running it. Bind named credentials on the new machine and install external dependencies separately. The scanner can reject common credential patterns but cannot recognize every sensitive value. Bundles accept up to 512 files and 16 MiB of decoded data.

## Package generated k6 requests

Use [requests.yaml](../examples/mixed-load/requests.yaml) to send two GETs per iteration without writing JavaScript. The following example requires a development build with generated k6 load plans. For an existing script, use the [mixed project](#package-jmeter-requests-and-k6-together).

```yaml
execution:
  - executor: k6
    scenario: library
    loadSource: yaml
    concurrency: 3
    iterations: 4
scenarios:
  library:
    defaultAddress: http://127.0.0.1:41417
    headers:
      X-Reader: demo
      X-Edition: paperback
    requests:
      - url: /api/books
        label: List books
      - url: /books/17
        label: Book details
        headers:
          x-reader: detail
```

**Check the load before running.** Portable generated k6 requires `loadSource: yaml` on the execution and positive integer `concurrency` and `iterations`. Three users share 3 × 4 = 12 iterations. Each iteration calls both endpoints, giving 24 requests against this fixture. Omitting `loadSource` keeps the older local budget of four iterations total and prevents packing. See [k6 scheduling](executors.md#count-generated-k6-requests).

For portable generated k6, use a URL string for a GET, or a mapping with `url` and optional `method`, `label`, `body` and `headers`. Use GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS. Supply a nonblank label and a string body when present. Leave out URL fragments, credentials and execution `env`. Limit substitutions to the CSV query values below. For an authored k6 script, put `script` in the scenario. For a fixed iteration count, its execution may omit `loadSource` or set it to `yaml`. For [timed scripts](#package-a-timed-native-k6-script), use `loadSource: yaml`. Declare [CSV inputs](#package-csv-inputs-for-k6-and-jmeter) explicitly.

### Use CSV query values with k6

For a generated `requests` list, put `dataSources: [books.csv]` or `data-sources: [books.csv]` on the scenario. Keep `loadSource: yaml` on the execution. Omit `files`, live control and error body capture. Use one adjacent public UTF-8 CSV and fill a whole query value such as `?q=${csv.title}`. [Try two requests per row](executors.md#reuse-one-csv-row-across-generated-k6-requests).

All requests in an iteration read the same row. The next iteration advances one row and wraps at the end of the file. Omit the local `dataOffset` when packing. Managed workers receive consecutive offsets based on their iteration budgets. For example, two workers with three iterations and two requests per iteration start at offsets 0 and 3. Each sends six requests. Review the full CSV and target before approving the revision. Frozen inspection reports `plan.k6Csv: true`. If a Locust execution uses the same CSV, expect one copy in the package and both `plan.k6Csv` and `plan.locustCsv` set to true. Each engine advances independently.

### Group requests in portable load tests

In [the grouped example](../examples/mixed-load/grouped-requests.yaml), each iteration of the generated k6 test opens the catalog and fetches one book. You can group related actions and nest groups without changing request order.

```yaml
requests:
  - transaction: Browse
    do:
      - url: /api/books
        label: List books
      - transaction: Read
        do:
          - url: /books/17
            label: Book details
            headers:
              x-reader: detail
```

The archive preserves the YAML tree. Each worker checks every destination and header in that tree. Use literal, nonblank group names and nonempty `do` lists. The portable limit is 63 levels of grouping.

| Engine | Execution with three users and four iterations |
| --- | --- |
| k6 with `loadSource: yaml` | 12 passes through the list, 24 requests. Only requests produce timings. |
| Locust | 12 requests in total. Groups consume no extra request slots. |
| JMeter | 12 passes through the list, 24 requests. Each named group becomes a transaction controller. |

For JMeter, set `includeTimers: true` to include timers in controller duration or `forceParentSample: true` to report a parent sample. The alternate spellings are `include-timers` and `force-parent-sample`. Omit these flags for k6 and Locust. When switching to JMeter or Locust, remove `loadSource`.

### Share an origin across requests

In portable generated JMeter, k6, Gatling and Locust scenarios, set `defaultAddress` beside `requests` to choose one origin. The example resolves `/api/books` to `http://127.0.0.1:41417/api/books`. Changing the origin moves both requests together. Existing lists of absolute HTTP or HTTPS URLs work without `defaultAddress`.

- Use a literal lowercase origin such as `https://library.example` or `http://127.0.0.1:41417`. Omit the trailing slash, path, query, fragment and credentials. Put any shared path prefix on each request.
- Start each path with exactly one slash. An absolute URL must match the configured scheme, host and port. For example, `http://localhost:41417/books/17` uses a different host from the sample origin.
- With `defaultAddress`, portable projects reject `books/17`, `//other.example/books`, backslashes, fragments, dot segments such as `/books/../admin` and variable substitutions except for CSV query values in [k6](#use-csv-query-values-with-k6), [Gatling](#package-generated-gatling-requests) or [Locust](#use-csv-query-values-with-locust). Omit `defaultAddress` from script scenarios.

### Set headers for a request list

Generated JMeter, Locust, Gatling and k6 lists accept `headers` on the scenario and on individual requests. A request overrides a matching name regardless of case for that request alone. Here both requests send `X-Edition: paperback`. The first sends `X-Reader: demo` and the second sends `x-reader: detail`.

Use public literal strings only. Anyone with the bundle can read the values. Keep names unique within each map, including case variants. Omit credentials, cookies, variable substitutions, leading whitespace and line breaks.

To reuse this list with JMeter or Locust, change `executor` and remove `loadSource`. JMeter runs the list four times on each thread. [Locust](#package-a-generated-locust-request-list) counts individual client requests, so the same settings allow 12 requests.

### Run locally and preview two workers

From the repository root, start the [library server](../examples/journey/server.mjs) in one terminal.

```sh
node examples/journey/server.mjs
```

In another terminal, with [k6 available](native-tools.md), run the file directly. Expect 12 successful calls to each URL. Stop the server with Ctrl+C when finished.

```sh
miniperf -n examples/mixed-load/requests.yaml
```

Packing and inspection work offline without the server or k6. Preview the manifest first.

```sh
miniperf project pack examples/mixed-load/requests.yaml --json
```

Check that the only file is `requests.yaml`. Substitute the returned `revision` for `REVISION` below and choose a fresh output file.

```sh
miniperf project pack examples/mixed-load/requests.yaml --revision REVISION --output requests.json
miniperf project inspect requests.json --revision REVISION --frozen --workers 2 --json
```

Look for `plan.version` equal to 2. Read `workers[].executions[].totalIterations` for each worker's share. The last column follows from the two URLs in this list.

| Worker index | Users | Shared iterations | Expected requests |
| --- | ---: | ---: | ---: |
| 0 | 2 | 8 | 16 |
| 1 | 1 | 4 | 8 |

Before [managed execution](#register-and-launch-a-managed-revision), replace the loopback `defaultAddress` with an authorized origin reachable from the workers. Review the new revision and verify that the API and worker build support generated k6 requests, scenario headers and shared origins. Local inspection starts no workers.

## Package CSV inputs for k6 and JMeter

The [k6 script](../examples/load-lab/k6.js) and [generated JMeter plan](../examples/load-lab/jmeter.yaml) use the same [items.csv](../examples/load-lab/items.csv). Each plan runs one user twice. The fixture accepts book IDs `atlas` and `novel`. Keep the files together under `examples/load-lab`.

| Plan | CSV declaration | Files to expect in the manifest |
| --- | --- | --- |
| [Native k6](../examples/load-lab/k6.yaml) | `files: [items.csv]` alongside `iterations` on the execution. The script calls `open('./items.csv')`. | `k6.yaml`, `k6.js`, `items.csv` |
| [Generated JMeter](../examples/load-lab/jmeter.yaml) | `dataSources` alongside `requests` in the scenario. Use a string filename or a mapping with `path`. | `jmeter.yaml`, `items.csv` |

For a local npm installation, run the following from the directory containing `examples`. With a global install, use `miniperf` in place of `npx miniperf`. Packing reads the files without running the script or contacting the target.

```sh
npm install --save-dev --save-exact @maxoperf/miniperf
npx miniperf project pack examples/load-lab/k6.yaml --json
npx miniperf project pack examples/load-lab/jmeter.yaml --json
```

Check the manifest against the table. To inspect the k6 package, replace `REVISION` with its full revision hash. Choose a new output file. For JMeter, use its own YAML, hash and output filename.

```sh
npx miniperf project pack examples/load-lab/k6.yaml --revision REVISION --output books-k6.json
npx miniperf project inspect books-k6.json --revision REVISION --frozen --workers 1 --json
```

Both plans have room for one worker. Expect two planned iterations. A different CSV changes the revision, so review all rows before approving the new package. The archive contains the full data. Use public synthetic values and keep credentials out of filenames, headers and records.

### Choose the CSV declaration

For native k6, set `loadSource: yaml` on the execution. It is optional for a fixed iteration count and required for a timed script. Give the scenario a single `script` key pointing to a `.js` or `.ts` file in the project directory or a folder below it (`.ts` needs k6 1.x or newer). The packer follows relative `import`, `export ... from` and `require` statements and `open()` calls whose path is a string literal, resolved against the file that contains them, and stops when such a file is missing or outside the project. It reads the parsed script, so text in comments and strings is ignored, and a script with a syntax error cannot be packed. It does not evaluate computed paths, so list those files and `.proto` definitions under `files`. Files must be UTF-8 text. k6 `.tar` archives and binary inputs cannot be packed.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml
    concurrency: 1
    iterations: 2
    files: [items.csv]  # Explicit package dependencies
scenarios:
  books:
    script: k6.js
```

For generated JMeter, `dataSources: [items.csv]` uses the load defaults, including row recycling. Use a mapping for a finite input. This scenario uses the header row for the variable name.

```yaml
execution:
  - executor: jmeter
    scenario: books
    concurrency: 1
    iterations: 2
scenarios:
  books:
    dataSources:
      - path: items.csv
        loop: false  # Stop this thread at end of file
    requests:
      - url: http://127.0.0.1:8787/?item=${item}
        label: Find book
```

A JMeter mapping accepts `path`, string `delimiter` and `variableNames`, and booleans `loop`, `quoted` and `randomOrder`. See [JMeter CSV options](jmeter-csv.md). To substitute a column in the URL, keep the origin literal and omit `defaultAddress`. A portable JMeter plan with `defaultAddress` requires literal request URLs. Generated [k6](#use-csv-query-values-with-k6), [Gatling](#package-generated-gatling-requests) and [Locust](#use-csv-query-values-with-locust) request lists accept one CSV filename under `dataSources` for query values.

### Review file paths and worker behavior

- List each file once per declaration. For JMeter and Locust use a plain `.csv` filename such as `items.csv`, next to the YAML. Native k6 `files` also accepts relative `.csv`, `.json`, `.proto`, `.js`, `.ts`, `.xml` and `.graphql` paths. URL downloads, globs, generated paths, symbolic links and hard links are excluded.
- Use regular UTF-8 files. The portable load bundle allows up to 100 distinct assets besides the YAML, including scripts. Avoid names that differ only by case. The combined decoded size limit is 16 MiB including the entry file.
- Every worker receives the complete dataset. The worker split divides the workload without partitioning CSV rows. JMeter threads share a sequential cursor within one process. A separate worker starts its own cursor. The k6 lab uses each virtual user's `__ITER`. Repeated IDs are possible even with `loop: false` on JMeter.
- For local execution, start `node examples/load-lab/server.mjs` and run `npx miniperf -n examples/load-lab/k6.yaml` or `npx miniperf -n examples/load-lab/jmeter.yaml` in another terminal. Check the server log for both IDs. Stop the fixture with Ctrl+C.
- The lab binds only to loopback. Before a remote run, change the target in `k6.js` or the JMeter request to an authorized endpoint reachable from every worker. Check the response format and local run again. Review the new revision and use a deployment that supports these assets.

### Let a k6 script own its load

Set `loadSource: script` when `options.scenarios` defines the schedule, including `k6/browser` scripts. `concurrency` declares the peak VUs and `holdFor` the duration. Omit `iterations` and `rampUp`. See [managed script load](executors.md#choose-the-k6-schedule) for the checks and limits.

```yaml
execution:
  - executor: k6
    scenario: shop
    loadSource: script
    concurrency: 20   # Declared peak VUs
    holdFor: 600s     # Declared duration
    k6Version: "2"
scenarios:
  shop:
    script: tests/shop.js
```

## Package a timed native k6 script

Use a native `.js` file for a time-based load. This timed book lookup reuses the script and CSV above. Copy [k6.yaml](../examples/load-lab/k6.yaml) to `examples/load-lab/timed.yaml` and replace its execution list with this one.

```yaml
execution:
  - executor: k6
    scenario: books
    loadSource: yaml
    concurrency: 4
    holdFor: 6s # Includes the ramp. Remove iterations entirely.
    rampUp: 2s
    files: [items.csv]
```

Use whole-second strings from `1s` to `864000s` for `holdFor`. The optional `rampUp` defaults to `0s` and cannot exceed either `86400s` or the hold. Keep the scenario to `script: k6.js`. Generated k6 request lists and portable HTTP exports still need iterations.

Pack from the directory containing `examples`. Replace `REVISION` with the full preview hash and choose a new output file.

```sh
miniperf project pack examples/load-lab/timed.yaml --json
miniperf project pack examples/load-lab/timed.yaml --revision REVISION --output timed.json
miniperf project inspect timed.json --revision REVISION --frozen --workers 2 --json
```

Expect `iterations: null` in the timed plan execution and `totalIterations: null` in each worker execution. Each worker gets two users, `durationMs: 6000` and `rampMs: 2000`. The ramp leaves four seconds at the target. Use observed results to count completed requests.

Before [registration](#register-and-launch-a-managed-revision), confirm timed k6 support on the target deployment. Check the script and all files, replace loopback with an authorized reachable target, then retest and repack. MaxoPerf placement allows up to 86,400 seconds **including overhead**. Leave time for startup and completion. Review the limit, user count and cost estimate before authorizing a launch.

## Package a JMeter terminal session

Use the [terminal example](executors.md#jmeter-terminal-sessions) for a one-user, one-iteration session. All three synthetic profiles can use the same portable request sequence. Choose the protocol and terminal model together.

| `rteProtocol` | `rteConfig.terminalType` |
| --- | --- |
| `VT420` | `VT420-7` |
| `TN3270` | `IBM-3278-M2` |
| `TN5250` | `IBM-3179-2` |

Keep exactly three root keys for this example. Alongside `execution` and `scenarios`, include this handler registration.

```yaml
modules:
  jmeter:
    protocolHandlers: {rte: rte} # The only portable module setting.
```

You can spell the key `protocol-handlers` instead. Keep binary paths, plugin lists and installation checks in separate local settings.

- Set `executor: jmeter`, a scenario name and fixed positive integer `concurrency` and `iterations`. Use `protocol: rte` in that scenario.
- Give `rteServer` a literal hostname or IPv4 address and port. Include only `ssl`, `terminalType` and an optional `connectionTimeout` in `rteConfig`. Choose `TLS` for a compatible encrypted endpoint or `NONE` for a plaintext fixture. Keep every value static and public.
- Start with `CONNECT`, send one or more `SEND_INPUT` actions with `attentionKey: ENTER` and finish with `DISCONNECT`. Label each action. Omit `fields` or pass `[]`. On CONNECT or SEND_INPUT, use `waitFor: {text: {regex: READY, timeout: 2s}}` for an optional screen check. Use simple literal text and include a timeout with each wait.
- Leave out dynamic placeholders, credentials, text entry, custom samplers, extractors and control flow. Keep failed-exchange capture off.

Follow the [pack and frozen inspection commands](executors.md#jmeter-terminal-sessions). Check the revision, `plan.jmeterRte: true`, worker split and planned users before sharing. A successful local inspection confirms the archive shape. It cannot verify server reachability or worker support.

For [project exchange](#exchange-projects-with-maxoperf), replace loopback with a reachable authorized target, rerun locally, then repack and inspect the new revision. Upload `terminal.yaml` under a fresh project entry name. Use a MaxoPerf release and worker image certified for this terminal profile. At [registration](#register-and-launch-a-managed-revision), select `--workers 1` for this example. Omit runtime AI, project tools, public environment bindings, workspace secrets and tunnels. Review the saved test and obtain separate launch approval before sending traffic.

## Package JMeter requests and k6 together

The [mixed example](../examples/mixed-load/load.yaml) runs one user per scenario for two iterations each. JMeter reads the request list. k6 runs [purchase.js](../examples/mixed-load/purchase.js) with the target from its execution row. Both point to the local library fixture.

```yaml
execution:
  - scenario: catalog
    concurrency: 1
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 1
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
```

Preview the files and revision without starting a load test.

```bash
miniperf project pack examples/mixed-load/load.yaml --json
```

You should see only `load.yaml` and `purchase.js`. Packing reads the script without running it. Changing either file changes the revision. Keep each script beside the YAML. Review the script and [declare any CSV files](#package-csv-inputs-for-k6-and-jmeter) before sharing. Only `TARGET` and `TEST_*` string values are supported in the k6 environment. Keep secrets out of both files.

To check the worker count and the users per scenario locally, replace `REVISION` with the preview hash and use a new output file.

```bash
miniperf project pack examples/mixed-load/load.yaml --revision REVISION --output load.json
miniperf project inspect load.json --revision REVISION --frozen --json
```

The version 2 plan should show two users and one worker. Each execution has two iterations. The inspector reads the saved project without launching either executor. From Node.js, use the same check in your editor or review script.

```js
import { inspectFrozenJourneyBundle } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('load.json', process.env.REVISION);
console.table(plan.executions.map(({ name, executor, users, iterations }) =>
  ({ name, executor, users, iterations })));
```

For a managed run, replace both loopback URLs with a target you control that the worker can reach. Preview the new revision. Follow [project exchange](#exchange-projects-with-maxoperf) using `examples/mixed-load/load.yaml` and a fresh name such as `mixed`. At [registration](#register-and-launch-a-managed-revision), use `--workers 1` and omit synchronized start and runtime AI options. This development path requires a worker certified for both load executors. The preview should show two users. Check the revision and destination before authorizing traffic.

### Preview a distributed load before launch

The [two-worker example](../examples/mixed-load/group.yaml) assigns three users to JMeter and two to k6. Each scenario requests two iterations. From the repository root, preview the revision and substitute its hash for `REVISION`.

```bash
miniperf project pack examples/mixed-load/group.yaml --json
miniperf project pack examples/mixed-load/group.yaml --revision REVISION --output group.json
miniperf project inspect group.json --revision REVISION --frozen --workers 2 --json
```

Look at `workers` in the output. Every worker needs at least one user per scenario. The smaller scenario has two users, so a request for three workers fails before launch.

| Worker index | JMeter users | JMeter iterations in total | k6 users | k6 iterations in total |
| --- | ---: | ---: | ---: | ---: |
| 0 | 2 | 4 | 1 | 2 |
| 1 | 1 | 2 | 1 | 2 |

The worker with the lower index receives the extra JMeter user. JMeter runs two loops on each thread. k6 shares each worker's iteration budget across its local users. This example makes one HTTP request per iteration. A script that calls several endpoints can send more requests. Native thread and virtual user numbers are local to each process.

For an agent or Node.js integration, read the approved file and check the same split programmatically.

```js
import { inspectFrozenJourneyBundle, previewLoadWorkers } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('group.json', process.env.REVISION);
const workers = previewLoadWorkers(plan, 2);
console.table(workers.map(({ index, users }) => ({ index, users })));
```

To run in a development MaxoPerf installation with distributed load support, replace both loopback targets, review the new revision and [upload the project](#exchange-projects-with-maxoperf). Use `--workers 2` at registration. The CLI requests a synchronized start. A certified distributed worker image is required. Review the five users and the traffic budget before confirming. The worker applies the YAML schedule to k6. Keep the schedule in YAML and omit competing schedule options from the script. This path does not support runtime AI or live pause.

### Preview weighted worker groups

To compare two ways to divide the same load, copy [k6.yaml](../examples/load-lab/k6.yaml) to `examples/load-lab/weighted.yaml`. Set `concurrency: 11` and `iterations: 3`. Keep the script and CSV beside the YAML. Run the first command and replace `REVISION` with the resulting hash.

```sh
miniperf project pack examples/load-lab/weighted.yaml --json
miniperf project pack examples/load-lab/weighted.yaml --revision REVISION --output weighted.json
miniperf project inspect weighted.json --revision REVISION --frozen --workers 3 --json
miniperf project inspect weighted.json --revision REVISION --frozen --worker-groups '[{"count":2,"weight":2},{"count":1,"weight":1}]' --json
```

If you already have the [registration file](#register-load-across-aws-regions), use the same file for this comparison. MiniPerf validates the rows locally, uses their order, counts and weights, and omits the region names from the worker summary. The bundle stays unchanged.

```sh
miniperf project inspect weighted.json --revision REVISION --frozen --regions @regions.json --json
```

The flat preview assigns `[4, 4, 3]` users. With weights of 2 and 1 the groups receive seven and four users. The first group divides seven users across two workers. The second keeps four on one worker. That gives `[4, 3, 4]` users and `[12, 9, 12]` iterations. A group's `count` changes how many workers share its allocation. Its `weight` applies once to the whole group.

Use the same groups with the SDK. Set the `REVISION` environment variable to the reviewed hash first.

```js
import { inspectFrozenJourneyBundle, previewLoadWorkers } from '@maxoperf/miniperf';

const { plan } = await inspectFrozenJourneyBundle('weighted.json', process.env.REVISION);
const groups = [{ count: 2, weight: 2 }, { count: 1, weight: 1 }];
const workers = previewLoadWorkers(plan, groups);
console.table(workers.map(({ index, groupIndex, users, executions }) => ({
  index, groupIndex, users, iterations: executions[0].totalIterations
})));
```

Both previews run offline. They leave the package unchanged. For a managed load, [register the ordered AWS regions](#register-load-across-aws-regions) explicitly. Review that placement separately before approving a run.

## Time a portable HTTP request list

For JMeter, Locust or Gatling, choose an explicit executor and replace `iterations` with `holdFor`. Keep `concurrency`. Only Gatling in this group needs `loadSource: yaml`. Use whole seconds, for example `rampUp: 1s` and `holdFor: 3s`. Each worker runs the full four seconds. Check for `rampMs: 1000`, `durationMs: 4000` and `totalIterations: null` in the worker inspection.

Timed workers each cycle through their own copy of the CSV from row one. Use fixed iterations for predictable offsets. Gatling waits for the current request to finish at the deadline. Locust can cancel an active request per user. Budget extra time for setup and shutdown in the managed run limit. Use the [Gatling example](gatling-generated.md#run-a-portable-request-list) to compare both schedules.

## Package generated Gatling requests

Start with the [two-user Gatling example](gatling-generated.md#run-a-portable-request-list). Its `search.yaml` and `items.csv` are the entire project. Run the first command from their directory and substitute the returned hash for `REVISION`. Pick a new archive filename.

```sh
miniperf project pack search.yaml --json
miniperf project pack search.yaml --revision REVISION --output search.json
miniperf project inspect search.json --revision REVISION --frozen --workers 1 --json
miniperf project inspect search.json --revision REVISION --frozen --workers 2 --json
```

Expect `plan.gatlingCsv: true` for CSV input. The preview reads the frozen files without starting Gatling.

| Workers | User assignment | Iterations per worker | Starting row offsets |
| --- | --- | --- | --- |
| 1 | Both users together | 2 | 0 |
| 2 | One user each | 1 | 0 and 1 |

With fixed iterations, a worker starts at the number of users assigned to earlier workers multiplied by `iterations`. It reuses one row for all requests in an iteration and wraps at the end of the file. The [four-row walkthrough](../site/guides/gatling.md#pack-a-generated-gatling-request-list) shows how the offsets change with two iterations per user.

- Set `executor: gatling` and `loadSource: yaml`. Choose 1–10,000 users and either a [time budget](#time-a-portable-http-request-list) or a positive integer iteration count. For fixed runs, users times iterations must fit within 2,147,483,647. Omit live control, execution overrides and scripts.
- Use a flat `requests` list of URL strings or mappings with `url` and optional `method`, `label`, `headers` and string `body`. Choose GET, POST, PUT, PATCH, DELETE, HEAD or OPTIONS. Keep labels unique, including defaults such as `request-1` for the first item. Omit assertions and transaction groups.
- For CSV, set scenario `dataSources: [items.csv]` and use a whole query value such as `?item=${csv.item}`. Include one adjacent public UTF-8 CSV with unique ASCII identifier headers. Keep data raw for URL encoding. Leave out `files`, feeder mappings, native expressions and custom offsets.

Before [upload](#exchange-projects-with-maxoperf), replace loopback with an authorized reachable origin, test the change and review the new revision. For [registration](#register-and-launch-a-managed-revision), confirm that the MaxoPerf version and worker image support generated Gatling requests and the selected CSV profile. Keep failed-exchange capture off. Check the region, worker count and request budget before approving launch. Successful local inspection cannot establish hosted availability.

## Package a generated Locust request list

Use [locust.yaml](../examples/mixed-load/locust.yaml) to review five users and a budget of 20 client requests. The example uses two URLs on the local library server. Pack and inspect from the repository root without starting the server or installing Locust.

```bash
miniperf project pack examples/mixed-load/locust.yaml --json
```

Check that the only asset is `locust.yaml`. Copy the returned `revision` into both commands in place of `REVISION`. Choose a fresh output filename.

```bash
miniperf project pack examples/mixed-load/locust.yaml --revision REVISION --output locust.json
miniperf project inspect locust.json --revision REVISION --frozen --workers 2 --json
```

Look for `plan.version: 2` and `executor: locust`. For Locust, `totalIterations` counts **client requests**. Each worker shares its budget across its users. Each request in the list consumes one slot, including a request that follows redirects. The list repeats in order until the budget runs out or time expires. A user might stop halfway through the list.

| Worker index | Users | Iterations setting | Request budget |
| --- | ---: | ---: | ---: |
| 0 | 3 | 4 | 12 |
| 1 | 2 | 4 | 8 |

To try the example locally, install [Locust](executors.md#run-a-locust-request-list) and start `node examples/journey/server.mjs` in a separate terminal. Run `miniperf -n examples/mixed-load/locust.yaml` and look for 20 passing requests. Stop the library server with Ctrl+C.

### Choose portable Locust settings

- Set `executor: locust`, a unique scenario name, and positive integer `concurrency`. Choose positive integer `iterations` or a [time budget](#time-a-portable-http-request-list). A load plan accepts up to 100 executions and 10,000 users in total. Every worker needs at least one user per scenario.
- Give the scenario a nonempty `requests` list. Use an absolute HTTP or HTTPS URL or a [path under `defaultAddress`](#share-an-origin-across-requests) for a GET, or a mapping with `url` and optional `method`, `label`, `body`, and `headers`. Omit credentials and fragments from URLs. Choose GET, POST, PUT, PATCH, DELETE, HEAD, or OPTIONS.
- Use nonblank labels, text bodies, and string header values. Keep header names unique regardless of case. Avoid leading whitespace and line breaks in values. Leave credentials, cookies and environment settings out of the project. Limit substitutions to the CSV query values below.
- Keep Python scripts, assertions and custom timing in a [local Locust configuration](executors.md#run-a-locust-request-list). Portable Locust accepts only generated request lists. Add JMeter and k6 as separate executions in the same load plan.

### Use CSV query values with Locust

For a generated `requests` list, set `dataSources: [books.csv]` or `data-sources: [books.csv]` on the scenario. Put one public UTF-8 CSV next to the YAML and use a whole query value such as `?q=${csv.title}`. MiniPerf URL-encodes each raw title. [Run the local example](executors.md#rotate-search-terms-in-generated-locust-requests) and remove any local `dataOffset` before packing. Review the CSV in the package and disable error body capture. Locust master mode cannot use this input.

Each worker shares a cursor among its users. With fixed iterations, managed execution assigns contiguous request positions. For example, two workers with three requests each start at offsets 0 and 3. With four rows, the first worker draws rows 1, 2, 3 and the second draws 4, 1, 2. Completion order can differ. Use at least one row per planned request if you need to avoid cycling.

The default Locust deadline is ten seconds. Local runs stop at the first limit. A managed run that ends below its request budget fails even if Locust exits successfully. Reduce the budget if the target needs more time.

Before requesting a managed run on a development MaxoPerf installation, check that the certified worker advertises `miniperf-locust-v1` and supports every other executor in the plan. Replace loopback addresses with authorized targets reachable from the workers. Review the new revision before [uploading](#exchange-projects-with-maxoperf) and [registering](#register-and-launch-a-managed-revision) with `--workers 2`. Local inspection gives no assurance of hosted availability.

## Pin a native HTTP driver

Add `driver: k6`, `jmeter`, `locust` or `gatling` alongside `executor: http` in one execution record. Keep the scenario to literal requests and [runtime AI steps](#let-runtime-ai-follow-an-api-response), with fixed users and iterations. Compile the project, review the target and use `--allow-generated` for local execution. The [bookstore walkthrough](../site/guides/native-api.md) covers provider selection, the decision limit and packing for MaxoPerf.

## Prepare a report without sending test traffic

Run `miniperf project report RESULTS_DIRECTORY --output report.json` against a completed native journey or external results import. Built-in journey reports use schema version 1. Frozen native HTTP reports use version 3 and name the driver in `executor`. Imported reports use version 2 with `executor: external-results-loader` and permit a request-only report without creating parent samples. All three are untrusted. Add `--json` for machine-readable output. The SDK equivalent is `await externalReport(directory)`. The reader verifies the local KPI and error files, reconciles the outcome counts and emits per-second buckets with hashed labels. It omits raw messages, recordings and model responses. Hashed labels can still be correlated across reports.

The report marks its provenance as external and untrusted. These commands work offline.

For a local agent, use the read-only MCP tool `project_manifest` with a workspace-relative YAML path. It returns a revision, byte size, file count and binding counts. Use `results_export_preview` with a relative results directory to get the report identity, provenance and summary statistics. Both tools omit source, filenames and raw evidence. The CLI handles writing the reviewed files.

## Check a packed run before allocating workers

For a journey, compile the project first, then pack it with its lock. For a load plan, pack the YAML directly. Inspect exactly the bundle you intend to run. The optional revision argument protects against inspecting a different valid bundle.

```sh
miniperf project inspect library.json --frozen --revision REVISION --json
```

The check restores the archive into a private temporary directory and runs the same frozen compiler and structural checks as replay. It removes the temporary checkout on exit. A changed flow with an old lock fails even when the archive digest is valid. Recompile from reviewed source and pack again.

Check `plan.coordination` before choosing a worker count. A frozen archive with `"coordination": "shared-v1"` needs one copy of the shared state for the whole run. Use one worker unless the frozen plan and your managed release both support a coordinated group. A single worker can still run many users. The [handoff example](../examples/journey/shared-workers.yaml) runs two users on one worker. A worker limit of one by itself can also mean the scenario has only one user.

Before packing, run `miniperf plan examples/journey/shared-workers.yaml --json` or call `project_validate` in the local MCP. Check each scenario for `coordination`. The indicator covers declared shared variables and shared actions, including actions inside branches and loops. It never includes queue names or shared values. A request body containing a key named `push` remains ordinary request data.

Read `plan.executions` in order. A concurrency of three on two browsers contributes six users. `plan.users` totals the matrix across executions. `plan.maxWorkers` limits partitioning. Capacity still needs separate approval. Projects with hooks or project tools need a single worker. The [local](#share-a-queue-across-two-local-workers) and [cross-host](#share-state-across-hosts-with-mutual-tls) SDK supervisors can coordinate a shared project independently of MaxoPerf. Inspect the browser flag even when an execution is labeled HTTP. A cookie transfer can require a browser.

For shared state, `maxWorkers` stays at one for independent execution. A second field, `coordinatedMaxWorkers`, gives the ceiling with a coordinator. For example, the handoff project reports the following limits.

```json
{ "coordination": "shared-v1", "maxWorkers": 1, "coordinatedMaxWorkers": 2 }
```

The ceiling is the smallest user count across all executions, capped at 10,000. MiniPerf omits the second field when fewer than two users can participate in each execution, or when runtime AI, project hooks, tools or MCP servers prevent this kind of placement. If the field is missing, use `maxWorkers`. These limits come from inspection. Leave them out of your YAML.

MaxoPerf also checks the synchronized start, installed coordinator and certified runner release. An uncertified deployment still requires one worker. If a group request fails, inspect the release and placement before changing the requested count.

```js
import {inspectFrozenJourneyBundle} from '@maxoperf/miniperf';

const {plan, bindings} = await inspectFrozenJourneyBundle('library.json', reviewedRevision);
for (const execution of plan.executions) {
  console.log(execution.name, execution.users, execution.browsers, execution.tunnels);
}
console.log(plan.decisionBudget, plan.permissions, bindings);
```

Agents can use the result to explain runtime decision estimates and request missing bindings. An unknown estimate stays unknown. No tools, browsers, network requests or inference providers run during inspection. Names and file paths may be private. Do not treat the report as permission to execute a project or as proof of provider access, browser availability or final cost.

## Exchange projects with MaxoPerf

These development commands require the matching MaxoPerf project API. Use a project where you can edit tests. Set MAXOPERF_ORIGIN to the HTTPS API origin without a path, ACCOUNT_ID and PROJECT_ID to the destination identifiers, and MAXOPERF_TOKEN to your bearer token in the environment. Keep the token out of YAML and shell history. HTTP is available only on loopback for local development.

Preview the transfer in Bash. The preview reads the current remote revision. Review the destination, changed files, missing bindings and local connections. Inspect every file for sensitive contents before sending it.

```bash
target=(--origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" --name library --token-env MAXOPERF_TOKEN)
miniperf cloud diff examples/journey/miniperf.yaml "${target[@]}"
miniperf cloud push examples/journey/miniperf.yaml "${target[@]}" --json
```

Replace REVISION with the preview's local hash. For updates copy both the base hash and the base sequence from the preview. A concurrent change stops the update. Pull the other copy into a new directory, merge changes locally and preview again.

```bash
miniperf cloud push examples/journey/miniperf.yaml "${target[@]}" --apply --revision REVISION --base new
miniperf cloud pull "${target[@]}"
miniperf cloud pull "${target[@]}" --apply --revision REVISION --output library-copy
miniperf cloud sync examples/journey/miniperf.yaml "${target[@]}" --direction push
```

Use sync with an explicit push or pull direction to compare both copies before transferring. Review the downloaded code and restore local secret bindings before running it.

### Pin a local run to a project revision

For the library example, start `node examples/journey/server.mjs` in another terminal, install Chrome and review [the local tool](../examples/journey/catalog.mjs) before trusting it. Compile first, then inspect the project manifest. Use its full `revision` for `REVISION`. Pick a new results directory for each pinned run.

```bash
miniperf compile examples/journey/miniperf.yaml
miniperf project pack examples/journey/miniperf.yaml --json
miniperf run examples/journey/miniperf.yaml --frozen --trust-tools --project-revision REVISION --json
```

The SDK accepts the same pin. Pass the hash you reviewed, including changes to flows, datasets and locks.

```js
import { runJourney } from '@maxoperf/miniperf';

const report = await runJourney('examples/journey/miniperf.yaml', {
  frozen: true,
  projectRevision: 'REVISION',
  trustTools: true,
  directory: 'library-results',
  onExecutionStart: () => console.log('Starting scenario workers'),
  signal: AbortSignal.timeout(60000)
});
console.log(report.directory);
```

The terminal stays in `STARTING` during validation, compilation and run setup. The SDK calls `onExecutionStart` once before dispatching scenario workers. This is when the terminal switches to `RUNNING`. A project that fails validation goes straight to `FAILED`. Wait for samples to confirm traffic.

If another writer updates the cloud project, keep the original results directory intact. Add `--at REVISION` to both upload commands below to select the original snapshot. For MCP, set `at` on `cloud_preview`. A mismatched revision stops the transfer. The local `project.revision` file contains only the source hash. It cannot certify the run or its environment.

### Upload local results

To share a completed local test, check that the destination revision matches the project you ran. Replace RESULTS_DIRECTORY with its output directory and DIGEST with the report hash from the first command.

```bash
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}"
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --apply --revision REVISION --digest DIGEST
```

Open **Local results** on the MaxoPerf project page to inspect totals, failures and percentile timings. Anyone with project viewing access can inspect these external summaries. The revision associates a report with a snapshot. It cannot prove which code produced the samples. Transfers never start a managed test or allocate runners.

### Compile an uploaded source into a separate copy

Project editors can list uploads and restores without downloading files. Unlike the name-scoped local MCP tool `cloud_sources`, the CLI lists the whole project. Results are newest first. Restoring an older revision creates a new sequence and preserves its hash.

```bash
miniperf cloud sources --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" --token-env MAXOPERF_TOKEN --json
```

Use the Bash target above with a project containing unpinned AI steps. Auto and compiled steps can reuse valid locks. Choose [compile-on-run](#compile-an-instruction-on-every-run) for fresh resolution. Supply its uploaded SHA256 revision and an existing test ID in the same project. Choose an unused output name and a fresh request key. Preview works offline.

```bash
selection=("${target[@]}" --revision "$SOURCE_SHA" --test "$TEST_ID"
           --output library-frozen --max-calls 2 --key library-compile-001)
miniperf cloud compile "${selection[@]}"
```

Check the destination, source revision and call limit (0 to 100). Applying can send instructions to the configured AI provider and consume quota. Only proceed with approval for that cost.

```bash
miniperf cloud compile "${selection[@]}" --apply --authorize-generation
```

If interrupted, look up the receipt with the exact same inputs. This never calls the model.

```bash
miniperf cloud compile-status "${selection[@]}"
```

For `pending` or `missing`, check again before taking action. For `failed`, investigate the reason before approving a new attempt with a fresh key. For `ready`, pull the returned name and revision into a new directory. Inspect the generated actions and locator order before registration. The source remains intact. Generation grants no runtime AI permission and starts no load.

#### Review and compile with the Node SDK

The named client lists only the configured project file. Select a reviewed revision by its full hash. Keep the selection and request key if the connection drops. This example separates preview, approval and recovery so a restart never implicitly repeats a generation request.

```js
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys({
  origin: process.env.MAXOPERF_ORIGIN,
  account: process.env.ACCOUNT_ID,
  project: process.env.PROJECT_ID,
  name: 'library',
  tokenEnv: 'MAXOPERF_TOKEN'
});
const selection = {
  revision: process.env.SOURCE_SHA,
  testId: process.env.TEST_ID,
  output: 'library-frozen',
  maxCalls: 2,
  key: 'library-compile-001'
};
if (process.env.ACTION === 'status') {
  console.log(await client.compilationStatus(selection));
} else if (process.env.ACTION === 'generate') {
  // Obtain the digest from the person who approved the preview.
  console.log(await client.compile(selection, {
    confirm: process.env.APPROVED_DIGEST,
    authorizeGeneration: true
  }));
} else {
  console.table(await client.sources());
  console.log(await client.previewCompilation(selection));
}
```

Changing the destination, revision, test, output, budget or key invalidates the approval digest. A successful response names a frozen copy. Pull and inspect it before you authorize any load.

### Register and launch a managed revision

These commands require a MaxoPerf API with MiniPerf registration and launch support. Use the same Bash `target` array as for the upload. For one region, supply `--region` and `--workers`. Portable load projects can also [use multiple AWS regions](#register-load-across-aws-regions). A matching deployment can resolve AWS, GCP or Azure from its catalog. Shared coordination requires AWS. Confirm the selected region, image and capabilities in the preview before launching. This path currently accepts [JMeter and k6 loads](#package-jmeter-requests-and-k6-together) as well as HTTP, browser and mixed journeys. The only supported project tools are [approved fixed resource reads](#approve-fixed-mcp-resource-reads). For [generated Locust requests](#package-a-generated-locust-request-list), [generated Gatling requests](#package-generated-gatling-requests) and [JMeter terminal sessions](#package-a-jmeter-terminal-session), first verify the worker capability. The provider must have a certified MiniPerf release and managed execution configured.

| Managed workload | [Public values](#register-public-environment-values) | [Workspace tunnels](#register-workspace-tunnels) | [Workspace secrets](#register-workspace-secrets) |
| --- | --- | --- | --- |
| Deterministic journey | Yes | Yes | Yes |
| Journey with [approved runtime AI](#approve-managed-runtime-ai) | Yes | Yes, with [separate AI origin approval](#review-a-tunnel-and-runtime-ai-together) | No |
| Load plan | No | No | No |

**Save the test without running it.** Replace `REVISION` with the full digest of the uploaded project. Choose fresh request keys for each new registration and launch. The examples below use fixed keys to demonstrate retries. Each key needs 8 to 128 letters, digits, underscores or dashes.

```bash
set -euo pipefail
register=(cloud register "${target[@]}" --revision REVISION --region us-east-1
          --workers 2 --seconds 600 --key save-cart-001 --output cart.review.json)
miniperf "${register[@]}"
miniperf "${register[@]}" --apply
```

The first command previews your choices locally. The second asks MaxoPerf to inspect the stored bytes and register the test. The requested duration limits execution. Each scenario must have enough users for every worker. Multi-worker registrations use a 30-second synchronized start window. The server may increase worker size for browser concurrency. The CLI writes a new private review file without overwriting an existing file. Keep this file outside the sources you publish.

**Review the load.** Inspect the exact uploaded project and confirm that you have permission to exercise every destination, including redirects. Check the user count, browser selection, duration limit, region, account, project and worker count. Estimated virtual user hours cover the maximum requested duration and do not quote a price.

```bash
launch=(cloud run cart.review.json "${target[@]}" --key run-cart-001)
miniperf "${launch[@]}" --json
```

The preview makes no network request. Its `confirm` digest covers the parsed review, destination and launch key. Changing any of them requires another preview. Give an agent a read-only review step first. Require explicit permission before it issues the following command, which can start billable load. Replace `CONFIRM` with the reviewed digest.

```bash
miniperf "${launch[@]}" --apply --authorize-load --confirm CONFIRM --json
```

The CLI and SDK submit approved runs to `POST /v1/runs` with `engineKind: miniperf`. Registration remains project-scoped. Use an API version that supports reviewed MiniPerf launches on the standard endpoint. The client sends one launch request per invocation and never switches endpoints after an error.

An accepted request returns a run ID and initial status. Monitor that run in MaxoPerf. If the connection drops, [check the receipt first](#check-a-launch-without-starting-work). If you still intend to start work, retry with the **same key, destination, credentials, review and confirmation**. A recovered receipt has `replayed: true` and `startsTest: false`, even when the original run was cancelled. A new key can create a second billable run. For a changed release, placement or project, register and review again. If registration succeeded but the local file could not be saved, repeat the registration with its original key and a new output path.

### Register load across AWS regions

Use `--regions` for a frozen **version 2 load plan** on a matching MaxoPerf deployment. Journeys, browser tests, runtime AI, public bindings, secrets and tunnels require the single-region workflow. The server verifies each AWS region against the current catalog, release and capacity policy. A local preview cannot establish availability.

First [inspect the worker groups](#preview-weighted-worker-groups). Keep their order, counts and weights. Add an approved AWS region to each group. This example gives two workers in `us-east-1` twice the **combined** share of one worker in `eu-west-1`. With 11 users the worker counts are 4, 3 and 4. Every scenario must give each worker at least one user. Reordering groups can change rounding, worker indices and CSV offsets.

Use the same Bash `target` array as for upload. Set `REVISION` to the reviewed digest of an uploaded project with a reachable, authorized destination. The first command previews offline. The second saves a registration and private review file without starting load.

```bash
regions='[{"region":"us-east-1","count":2,"weight":2},{"region":"eu-west-1","count":1,"weight":1}]'
save=(cloud register "${target[@]}" --revision "$REVISION" --regions "$regions"
      --seconds 600 --key save-weighted-001 --output weighted.review.json)
miniperf "${save[@]}" --json
miniperf "${save[@]}" --apply
```

If `maxoperf miniperf export-batch` produced a private `regions.json`, review the array and pass it directly. From the exported directory, preview the placement for the uploaded revision with the same destination flags.

```bash
miniperf cloud register "${target[@]}" --revision "$REVISION" --regions @regions.json \
  --seconds 600 --key save-weighted-002 --output weighted.review.json --json
```

The path after `@` resolves from the working directory. Use a regular UTF-8 file up to 64 KiB without symlinks or duplicate JSON keys. Keep the file private. The CLI reads it again on each invocation, so preview any change before repeating the command with `--apply`. Only the validated placement enters the registration. Export and upload never register a test or launch traffic.

Supply 2–100 unique AWS region entries. Each count is a positive integer and the total is at most 10,000. Each weight is a positive number up to 1,000,000. Decimal weights work. Omit `--region` and `--workers`. The CLI derives the first region and total worker count and requests a 30-second synchronized start window.

In the SDK, supply the matching first region and total explicitly. This alternative registers the same placement with a trusted [SDK scope](#register-and-launch-from-typescript).

```js
import { managedJourneys } from '@maxoperf/miniperf';

const regions = [
  { region: 'us-east-1', count: 2, weight: 2 },
  { region: 'eu-west-1', count: 1, weight: 1 }
];
const client = managedJourneys(scope);
const review = await client.register({
  revision: process.env.REVISION, seconds: 600, key: 'save-weighted-001',
  regions, region: regions[0].region, workers: regions.reduce((n, r) => n + r.count, 0)
});
console.table(review.test.placement.regions);
```

Compare every row in `test.placement.regions` with the approved split. Follow the [launch preview](#register-and-launch-a-managed-revision) with `weighted.review.json` and a fresh launch key. The confirmation covers the ordered placement. Register and review again after any change. An offline group preview or a migrated project never grants launch permission.

### Register public environment values

Use `cloud register --public-env FILE` to run the same frozen journey against a different site. This requires a matching MaxoPerf server and worker release. Use it with deterministic journeys or [combine it with runtime AI approval](#approve-managed-runtime-ai). Load plans cannot use this option.

**Values appear in plaintext in the registration review and the saved run configuration.** Only include information you can share with everyone who can read either. Keep passwords, tokens, cookies, signed URLs and other secrets out of the map. The CLI reads your MaxoPerf credential separately through `--token-env`.

Save this as `site.yaml`. The request uses the origin supplied for `SITE`.

```yaml
version: 1
scenarios:
  library:
    steps:
      - request:
          method: GET
          url: "${env.SITE}/choose"
          status: 200
```

For a local check, start `node examples/journey/server.mjs` in another terminal. Compile and run from the repository root.

```bash
miniperf compile site.yaml
SITE=http://127.0.0.1:41417 miniperf run site.yaml --frozen --env SITE --json
```

Expect one successful iteration. [Upload the compiled project](#exchange-projects-with-maxoperf) using `site.yaml` as the entry file. The local `SITE` value stays on your machine. For managed execution, save the following JSON object as `site.public.json` outside the project. Replace the example origin with a site you control where the workers can reach `/choose`.

```json
{"SITE":"https://library.example"}
```

Use the same Bash `target` array as for the upload. Replace `REVISION` with the uploaded digest and adjust the file path if needed.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-site-001 --output site.review.json
      --public-env ../site.public.json)
miniperf "${save[@]}" --json
```

Check the actual destination and every value before saving. Registration creates the test. The final command below previews the launch without starting traffic.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run site.review.json "${target[@]}" --key run-site-001 --json
```

The launch uses the values in `site.review.json`. Pass `--public-env` only during registration. To change the site, register the revision again with a fresh registration key and review file. Review the new launch with a new launch key before [authorizing load](#register-and-launch-a-managed-revision).

[Follow a binding into the worker](journey-internals.md#follow-a-public-binding-into-the-worker) for archive compatibility and troubleshooting.

#### Validate the map

- Supply exactly the names referenced by the frozen journey, including shared flows. For `${env.SITE}`, use the key `SITE`. Case matters. Omit the option when there are no names.
- Use 1–32 unique keys of up to 64 ASCII characters each. Each key must match `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. MiniPerf sorts keys in ascending ASCII order for review. The names `__proto__`, `prototype` and `constructor` are reserved.
- Use strings of 1–1,024 characters without control characters. Quote numbers and booleans. The entire compact JSON object must fit in 4,096 UTF-8 bytes, including quotes and punctuation.

#### Register the same values with the SDK

Pass `publicEnv` as a map on `ManagedRegistration`. Use a trusted [SDK scope](#register-and-launch-from-typescript) and the uploaded revision. This example saves a test, so choose either this registration or the CLI registration above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-site-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://library.example' }
});
const preview = client.preview(review, 'run-site-sdk-001');
```

Show the approver `review.test.publicEnv` alongside the resolved target and `preview.confirm`. The confirmation digest covers every value. Keep the review and the approved digest together.

### Store local secrets

MiniPerf finds every `${secret.NAME}` in the project and its frozen lock, so a local run never needs `--secret` to name them. For each name it uses the first value found, in this order:

1. `--secret NAME`, which reads the environment variable of that name.
2. `.miniperf/secrets.env` beside the project, one `NAME=value` per line.
3. The user store managed with `miniperf secret set NAME`, only for a project it allows (see below).
4. A hidden prompt on a terminal, which offers to save the value. If an environment variable `NAME` exists and does not look like another system's credential, the prompt first asks `Use $NAME from the environment? [y/N]`. Without a terminal the run stops with `Missing secret NAME. Run: miniperf secret set NAME --for FILE`.

A project file is untrusted input, so MiniPerf never reads the environment for a name the project mentions unless you pass `--secret NAME` or answer yes at the prompt. The prompt offer skips names that usually hold other credentials: `AWS_*`, `GITHUB_*`, `GH_*`, `NPM_*`, `SSH_*`, `GOOGLE_*`, `AZURE_*`, `ANTHROPIC_*`, `OPENAI_*`, `MAXOPERF_*`, `MINIPERF_*` and common vendor token names. `miniperf doctor` also reads only the stores, never the environment.

```bash
miniperf secret set SHOPPER_PASSWORD          # hidden prompt, or pipe the value on standard input
miniperf secret set SHOPPER_PASSWORD --for ../other/miniperf.yaml   # also allow another project
miniperf secret list                          # names, with any project limits
miniperf secret rm SHOPPER_PASSWORD
```

A cloned project can name any secret, so the user store records which projects may use each name, by the real path of the project file, in `secret-projects.json` beside `secrets.json`. `secret set NAME` allows the project in the current directory (`miniperf.yaml`) by default. Use `--for FILE` (repeatable) to allow another project, or `--any-project` for every project. Outside a project, `secret set` allows any project. A stored value reaches another project only after you agree: on a terminal MiniPerf asks `Project PATH wants NAME. Allow? [y/N]` and remembers a yes; without a terminal the run fails with `Missing secret NAME for this project. Run: miniperf secret set NAME --for PROJECT`. `.miniperf/secrets.env` is implicitly allowed for the project beside it only, and `--secret` is unchanged. Entries stored before project lists existed stay usable by any project, and `secret list` says so once. An invalid `secrets.json` stops with `Secret store PATH is not valid JSON. Fix or delete it.`, and `miniperf doctor` reports it as a check error. A relative or empty `XDG_CONFIG_HOME` is ignored.

`secret set` writes `$XDG_CONFIG_HOME/miniperf/secrets.json` (default `~/.config/miniperf`) with mode 0600. Values never appear in output, locks or results. Managed assignments, public bindings and tunnels ignore all of this and use only their reviewed bindings.

### Register workspace secrets

Use `cloud register --secret-refs FILE` with a deterministic HTTP, browser or mixed journey on a matching MaxoPerf server and worker release. You can also supply [public environment values](#register-public-environment-values). Load plans and journeys that evaluate AI at runtime cannot use managed secret references.

**Approval pins each name to a workspace secret ID.** MaxoPerf rechecks authorization when the worker starts and resolves the latest value for that ID. A rotation under the same ID can therefore change the credential used by a later launch. Switching to a different ID requires a fresh registration and launch approval.

#### Use a token on one request

Save this as `catalog.yaml`. The request sends a bearer token to one endpoint and stops at redirects.

```yaml
version: 1
scenarios:
  catalog:
    steps:
      - request:
          method: GET
          url: "${env.SITE}/api/books"
          auth:
            bearer: "${secret.CATALOG_TOKEN}"
          followRedirects: false
          status: 200
```

For local replay, store `CATALOG_TOKEN` with `miniperf secret set CATALOG_TOKEN`. Set `SITE` to an authorized HTTPS origin without a trailing slash. The CLI flags take the variable names.

```bash
miniperf compile catalog.yaml
miniperf run catalog.yaml --frozen --env SITE --json
```

[Upload the compiled project](#exchange-projects-with-maxoperf) with `catalog.yaml` as its entry. For managed execution, save `../catalog.refs.json` outside the project. Replace the example ID with the ID of an existing secret in the destination workspace.

```json
{"CATALOG_TOKEN":"sec-0123456789"}
```

- Match every `${secret.NAME}` in the frozen journey and its shared flows exactly, including case. Omit the option if there are no secret bindings.
- Supply 1–32 unique names matching `^[A-Za-z_][A-Za-z0-9_]{0,63}$`. Each name has at most 64 ASCII characters. The names `__proto__`, `prototype` and `constructor` are reserved.
- Each ID must match `^sec-[a-f0-9]{10}$`. Never paste a secret value into this file, the public map, YAML or a review.

Use the [public map](#register-public-environment-values) at `../site.public.json` with just `SITE` set to the authorized catalog origin. Keep the same Bash `target` array as for the upload. Replace `REVISION` with the uploaded digest.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-catalog-001 --output catalog.review.json
      --public-env ../site.public.json --secret-refs ../catalog.refs.json)
miniperf "${save[@]}" --json
```

Check the workspace, ID, public origin and every request that uses the token. An approved test can send the credential to its target. After review, save the test and preview the launch.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run catalog.review.json "${target[@]}" --key run-catalog-001 --json
```

The launch preview reads the saved references. Check `test.secretRefs` and `test.publicEnv` before [authorizing load](#register-and-launch-a-managed-revision). Only registration takes `--secret-refs`. If access fails, verify the workspace, secret ID and permissions. Keep values out of troubleshooting logs. See [worker delivery](journey-internals.md#follow-a-workspace-secret-into-the-worker) for the transfer limit.

#### Register workspace secrets with the SDK

The optional `secretRefs` field on `ManagedRegistration` accepts a `Record<string, string>` of names to IDs. Use the same [trusted scope](#register-and-launch-from-typescript) and revision. Choose this registration or the CLI example above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-catalog-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://library.example' },
  secretRefs: { CATALOG_TOKEN: 'sec-0123456789' }
});
const preview = client.preview(review, 'run-catalog-sdk-001');
const { secretRefs, publicEnv } = preview.test;
```

Present the IDs and public destinations together for approval. Retain the private review file and approved digest for the launch job. The SDK needs no access to the catalog token value.

### Approve fixed MCP resource reads

Review the frozen revision, tunnel destinations and each entry in `plan.mcpResources.reads`. Compare the digest against `resourceReview.sha256`. Only approve known, versioned resources with positive worker counts and zero evidence reads. The digest covers the declarations. It cannot guarantee what a server will return.

Use one worker without shared state, secrets, hooks or runtime AI. Supply the reviewed digest separately from the [tunnel mapping](#register-workspace-tunnels). A tunnel alone never authorizes tools.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-stock-001 --output stock.review.json
      --tunnel-refs ../stock.tunnels.json --resource-sha256 "$APPROVED_SHA256")
miniperf "${save[@]}"
miniperf "${save[@]}" --apply
```

With the SDK, use `await managedJourneys(scope).register({key, region, revision, workers: 1, seconds: 600, tunnelRefs, resourceSha256: approvedSha256})`. Compare `test.resourceSha256` and `test.resourceReads` in the saved review with the frozen plan before authorizing a launch. Register again after any change.

For example, the following entry means two places in the frozen plan read `inventory.policy` from version 1.0.0 of the MCP server through the `stock` tunnel.

```json
{"name":"inventory.policy","tunnel":"stock","version":"1.0.0","worker":2,"evidence":0}
```

The `worker` field counts static call sites. Loops, users and iterations can multiply the actual requests. The `evidence` field counts reads for AI evaluation and must be zero for this managed mode. The server derives these details from the frozen source. Leave `resourceReads` out of registration, launch and receipt requests.

For local MCP, call `cloud_review` with `schemaVersion: "1.2.0"` and the saved test ID. Version 1.1.0 returns the digest alone for these reads. Version 1.0.0 rejects reviews with resource grants. When a review contains only the digest, inspect the matching frozen project to identify the resources before approval.

### Register workspace tunnels

Use `cloud register --tunnel-refs FILE` to route a frozen HTTP, browser or mixed journey through an **existing active tunnel** in the project's workspace. This requires matching MaxoPerf server and worker releases. Registration never opens a tunnel or exposes a local port. Keep the tunnel connected throughout the run.

You can supply [public values](#register-public-environment-values) alongside a tunnel. Deterministic journeys can also use [workspace secrets](#register-workspace-secrets). For [runtime AI through a tunnel](#review-a-tunnel-and-runtime-ai-together), omit secret references and approve AI origins separately. Load plans cannot use managed tunnel references.

#### Use the same alias locally and in MaxoPerf

Save this as `library.yaml`. The request uses the alias `library`. Keep the request path in YAML.

```yaml
version: 1
scenarios:
  browse:
    steps:
      - request:
          method: GET
          url: "${tunnel.library}/choose"
          followRedirects: false
          status: 200
```

For a local check, start `node examples/journey/server.mjs` in another terminal. Planning should list `library` as a required tunnel. The local run uses loopback and sends one request without publishing the fixture.

```bash
miniperf plan library.yaml --explain
miniperf compile library.yaml
LIBRARY=http://127.0.0.1:41417 miniperf run library.yaml --frozen --tunnel library=LIBRARY --json
```

[Upload the compiled project](#exchange-projects-with-maxoperf) with `library.yaml` as the entry. Save `../library.tunnels.json` outside the project. Replace the sample ID and origin with the pair from your active workspace tunnel. Verify that the service behind it serves `/choose` and that you have permission to test it.

```json
{"library":{"id":"tun-0123456789","origin":"https://library.example"}}
```

- Supply exactly the aliases used across the frozen journey and its flows. Omit the option for a project with no tunnels. The map accepts 1–32 unique, case-sensitive aliases. Each must match `^[A-Za-z_][A-Za-z0-9_-]{0,62}$` and fit in 63 ASCII characters. The names `__proto__`, `prototype` and `constructor` are reserved.
- Each entry has exactly two fields. Use an `id` matching `^tun-[a-f0-9]{10}$` and a canonical HTTPS `origin` up to 2,048 characters. Use a lowercase host. Omit wildcards, credentials, the default port, trailing slash, path, query and fragment. Keep tunnel tokens out of the file.
- The [worker's map of aliases to origins](journey-internals.md#follow-a-workspace-tunnel-into-the-worker) must fit in 8,192 UTF-8 bytes of compact, sorted JSON. This limit excludes the tunnel IDs.

Use the same Bash `target` array as for upload and replace `REVISION` with the uploaded digest. Preview the alias, ID and origin before saving.

```bash
save=(cloud register "${target[@]}" --revision REVISION --region us-east-1
      --workers 1 --seconds 600 --key save-library-001 --output library.review.json
      --tunnel-refs ../library.tunnels.json)
miniperf "${save[@]}" --json
```

After reviewing the destination, register the test and preview its launch.

```bash
miniperf "${save[@]}" --apply --json
miniperf cloud run library.review.json "${target[@]}" --key run-library-001 --json
```

Check `test.tunnelRefs` before [authorizing load](#register-and-launch-a-managed-revision). Pass `--tunnel-refs` only during registration. The launch uses the reviewed mapping. MaxoPerf checks the workspace, active state and exact origin at registration, launch and worker bootstrap. You can register before connecting the tunnel client. Launch and worker bootstrap also check whether the client is online. A local preview cannot verify connectivity. If the ID or origin changes, register again with a fresh key, then review the new launch. If the tunnel disconnects, restore it and [check the existing run](#check-a-launch-without-starting-work) before retrying.

#### Register a tunnel with the SDK

The optional `tunnelRefs` field on `ManagedRegistration` accepts a `Record<string, { id: string, origin: string }>`. Use your [trusted SDK scope](#register-and-launch-from-typescript) and uploaded revision. Choose this registration or the CLI registration above.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-library-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  tunnelRefs: { library: { id: 'tun-0123456789', origin: 'https://library.example' } }
});
const preview = client.preview(review, 'run-library-sdk-001');
const { tunnelRefs, publicEnv, secretRefs } = preview.test;
```

Show the reviewer all resolved destinations, public inputs and secret IDs together. If a request carries a credential, verify the service at the other end of the tunnel before approving. The launch digest covers the complete mapping.

### Send a token to a local MCP server

A frozen journey that [reads fixed MCP resources](#register-workspace-tunnels) can reach a server that requires a bearer token, such as a capability published with [`miniperf connect`](connect.md). Store the token as a workspace secret. Add its ID to the tunnel reference:

```json
{"stock": {"id": "tun-0123456789", "origin": "https://stock.example.com", "tokenSecretId": "sec-0123456789"}}
```

The alias must be usable as a secret name (letters, digits and underscores, not starting with a digit), and `--resource-sha256` is required. Registration shows the secret ID for approval. Each worker retrieves the current value when it starts and sends it only as the `Authorization` header to that alias. The value never appears in the project, the review file, the environment or the results. Do not declare secret bindings in the same project. A wrong, deleted or revoked token fails the run. This requires matching MaxoPerf server and worker releases.

### Recover a lost review file

Use the original account, project, name and origin in `target` and the registered MaxoPerf test ID. You need editor access to both the project and test. Preview the review before saving a new private file outside your source directory.

```bash
recover=(cloud review "${target[@]}" --test "$TEST_ID")
miniperf "${recover[@]}"
miniperf "${recover[@]}" --output ../cart.recovered.json --apply
```

MaxoPerf checks the frozen source, placement, bindings and any runtime AI permission again. Neither command starts traffic. Use the recovered file with `cloud run` and review the targets before authorizing a launch. If a launch might already have succeeded, [check its receipt](#check-a-launch-without-starting-work) with the original request key first.

In a trusted process, `await managedJourneys(scope).review(testId)` returns the full review. The file and JSON output include the proof and any public environment values. Keep them out of logs. For agents, the local MCP tool `cloud_review` requires `--allow-cloud` and returns a summary without proof, binding values or runtime origins. Older registrations may require the original file.

### Check a launch without starting work

Use the original launch key and registration review. You can check the current status even if you lost the response before saving the run ID.

```bash
miniperf cloud status cart.review.json "${target[@]}" --key run-cart-001 --json
```

* `found: true` includes the original `runId` and current `status`. Use that ID to inspect results in MaxoPerf.
* `found: false` means no committed receipt was visible. The launch may still be pending. Check again with the same key. A fresh key can start another billable run.
* A changed review, missing access or unavailable API produces an error. Preserve the review and key while you resolve it.

For a managed load run, look for `miniPerfCaptureStatus` in the JSON output or in the result of `await sdk.status(review, 'run-cart-001')`. It records the decision at launch, even if someone later changes the saved test.

| Value | What it tells you |
| --- | --- |
| `enabled` | The worker could capture failed exchanges. Check the report for retained samples. |
| `disabled` | The test had capture turned off at launch. |
| `image_unavailable` | The test requested capture, but the worker image lacked approval for it. |
| `unknown` | The stored run lacks consistent information about capture. |

A journey supports capture when it has explicit HTTP `request` steps with plain `transaction` and `label` names, and needs no tools, hooks, page scripts or file actions. Data sources and browser steps can be part of the same journey. MaxoPerf managed runs don't support capture yet for journeys with runtime AI, shared variables or shared actions, and project inspection doesn't advertise it for them. Only failed HTTP requests are sampled. A snapshot keeps the method, status and a few fixed response fields, never URLs, headers, request bodies or AI evidence. Tunnels, secret or public environment bindings and native HTTP drivers turn capture off.

To keep the same samples from a local journey run, set `MAXOPERF_RUNNER_ERROR_BODY_CAPTURE=1`. Capture is off without it. MiniPerf writes `maxoperf-error-bodies.*.json` to the results directory and warns when the project doesn't qualify.

Older servers and other workloads may omit this field. Leave it unset when absent. Clients reading the API directly can check the optional `X-MiniPerf-Capture-Status` response header. The receipt body stays the same.

This command never supplies load authorization. It reads the receipt through `POST /v1/projects/{projectId}/miniperf/receipts` and always reports `startsTest: false` on success. A lookup needs the same actor, account, project and reviewed settings, including any public environment values, workspace secret or tunnel references, or runtime AI policy. Keep the token in the configured environment variable.

### Cancel a managed run

Use the original registration review, launch key and trusted destination. You need permission to view the launch receipt and cancel the run. The first command only reads the current receipt.

```bash
stop=(cloud cancel cart.review.json "${target[@]}" --key run-cart-001 --mode graceful)
miniperf "${stop[@]}" --json
```

Check the account, project, run ID and current status. For a graceful shutdown the runner can finish work in progress. To request an immediate stop instead, change `--mode graceful` to `--mode kill` and preview again. **Force stopping can lose results.**

After approval, replace `CANCEL_DIGEST` with the cancellation preview's `confirm` value. A launch digest cannot authorize a stop. A graceful digest cannot authorize a kill.

```bash
miniperf "${stop[@]}" --apply --confirm CANCEL_DIGEST --json
miniperf cloud status cart.review.json "${target[@]}" --key run-cart-001 --json
```

MiniPerf checks the receipt again before sending `POST /v1/runs/{runId}/cancel`. The digest covers the reviewed project, original key, resolved run ID and mode. A missing or changed receipt stops the request. The server can return `stopping` while workers drain. Check status again until the run reaches a terminal state. If the response is lost, check status before retrying. Cancellation cannot undo actions that the test already performed.

### Approve managed runtime AI

Use this path on a MaxoPerf installation with the matching inspector, worker and runtime broker. You can combine [workspace tunnels](#review-a-tunnel-and-runtime-ai-together) and public values with the approved runtime policy. Keep workspace secret references out of runtime AI journeys. Compile and upload your journey first. Review every runtime step, including steps in shared flows. Inspect the pages for sensitive information before allowing the broker to send redacted browser evidence to the configured model. Masking cannot detect every secret.

#### Try a mixed reservation journey locally

The [reservation example](../examples/journey/managed-reservation.yaml) makes an HTTP request with a public reader label, then opens the library in Chrome. A compiled click reserves the book. Two ordered `assertText` actions check the status and button label. The first deliberately tries an outdated ID before the CSS selector `output#status`. Finally, a runtime AI assertion checks the visual placement of the status.

Start `node examples/journey/server.mjs` in another terminal. Compile the example from the repository root. To run it, use a MaxoPerf installation with [accountless evaluation](#use-maxoperf-runtime-ai-without-an-account) configured. This sends redacted browser evidence to the selected evaluator. Use only a test page you are authorized to share.

```bash
miniperf compile examples/journey/managed-reservation.yaml
SITE=http://127.0.0.1:41417 READER=demo miniperf run \
  examples/journey/managed-reservation.yaml --frozen --env SITE --env READER \
  --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000 --json
```

For managed execution, host the fixture where workers can reach it. Use the [public site procedure](#combine-a-public-site-with-an-ai-assertion) with both public inputs, for example `{"READER":"demo","SITE":"https://library.example"}`. Approve the actual library origin and keep the mode at `assert`. The reader label is public. Never replace it with a credential.

#### Review a tunnel and runtime AI together

This example uses one workspace tunnel for an HTTP request and a browser visit. A public reader label goes on the HTTP request. The runtime AI assertion checks the page in Chrome. Use a matching MaxoPerf API, inspector, worker and runtime broker.

Save the journey as `library-ai.yaml`. Keep AI instructions and directives static. Use the tunnel alias and public values in ordinary steps.

```yaml
version: 1
scenarios:
  browse:
    browsers: [chrome]
    steps:
      - request:
          url: "${tunnel.library}/api/books"
          headers: {X-Reader: "${env.READER}"}
          status: 200
      - go: "${tunnel.library}/choose"
      - ai:
          mode: runtime
          action: assert
          instruction: Check that the Paperback and Hardcover buttons are both visible
```

Compile with `miniperf compile library-ai.yaml`, then [upload the project](#exchange-projects-with-maxoperf). Use the [workspace tunnel file](#register-workspace-tunnels) at `../library.tunnels.json` with the ID and exact HTTPS origin of the active library tunnel. Save `{"READER":"demo"}` in `../reader.public.json`. This label appears in plaintext. Never put a credential there.

**A tunnel grants no AI permission.** Check the page and its final origin after redirects. Only include an origin in `--runtime-origin` if you approve sharing masked responses or browser evidence from that origin. The origin list limits runtime AI observations and actions. Ordinary browser navigation and HTTP requests can still reach other origins.

Replace `https://library.example` with the independently approved browser origin. Use the uploaded `REVISION` and the same Bash `target` array as for upload.

```bash
review=(cloud register "${target[@]}" --revision REVISION --region us-east-1
  --workers 1 --seconds 600 --key save-library-ai-001 --output library-ai.review.json
  --tunnel-refs ../library.tunnels.json --public-env ../reader.public.json
  --runtime-origin https://library.example --runtime-mode assert
  --max-decisions 3 --share-evidence)
miniperf "${review[@]}" --json
```

Review the tunnel ID, origin, public label and AI policy. Connect the tunnel client before launch. The following commands save the test and preview the run.

```bash
miniperf "${review[@]}" --apply --json
miniperf cloud run library-ai.review.json "${target[@]}" --key run-library-ai-001 --json
```

For an SDK registration instead, use the same [trusted scope](#register-and-launch-from-typescript) and replace both example origins after checking them independently.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-library-ai-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  tunnelRefs: { library: { id: 'tun-0123456789', origin: 'https://library.example' } },
  publicEnv: { READER: 'demo' },
  runtime: {
    origins: ['https://library.example'], modes: ['assert'],
    maxDecisions: 3, shareEvidence: true
  }
});
const preview = client.preview(review, 'run-library-ai-sdk-001');
```

The launch digest covers `test.tunnelRefs`, `test.publicEnv` and `test.runtime` together. Review all three before [authorizing load](#register-and-launch-a-managed-revision). Changes require a new registration and launch review. If the page redirects to an unapproved origin, the runtime step stops before sending evidence from that page. Check the redirect and the application behind the tunnel before considering a new approval.

#### Combine a public site with an AI assertion

In this example, the worker opens a cart using the public `SITE` value. The runtime model can check for a total without permission to click. Save this as `cart.yaml`.

```yaml
version: 1
scenarios:
  cart:
    browsers: [chrome]
    steps:
      - go: "${env.SITE}/cart"
      - ai:
          mode: runtime
          action: assert
          instruction: Check that the order summary shows a total
```

Keep **managed AI instructions and directives static** and within 2,000 characters in total per step, including guidance inherited from shared flows. Use `${env.SITE}` in ordinary journey steps such as `go` or an HTTP request. A prompt such as `Check the total on ${env.SITE}` contains a variable reference and cannot be used for managed evaluation.

Save `../cart.public.json` outside the project. Replace the example origin here and in the approval command with a site you control.

```json
{"SITE":"https://shop.example"}
```

**Review these choices independently.** `SITE` sets the navigation destination. The runtime policy lists eligible origins separately through `--runtime-origin` and limits what AI can do through `--runtime-mode`. If the cart redirects to a separate sign-in origin, the browser can navigate there, but the AI step cannot evaluate that page without explicit approval. Inspect the redirect before deciding whether to grant access. Never derive the list of approved origins automatically from the map.

Public values appear in plaintext in the saved metadata and review file. Keep secrets out of the [map](#validate-the-map), instructions and page. With `--share-evidence`, visible page content can reach the model even after masking.

Compile `cart.yaml` and [upload the project](#exchange-projects-with-maxoperf). Use that upload's `REVISION` and Bash `target` array. Preview registration first.

```bash
review=(cloud register "${target[@]}" --revision REVISION --region us-east-1
  --workers 1 --seconds 600 --key save-runtime-001 --output runtime.review.json
  --public-env ../cart.public.json
  --runtime-origin https://shop.example --runtime-mode assert
  --max-decisions 3 --share-evidence)
miniperf "${review[@]}" --json
```

Check the values, origins, modes and decision budget. Save the test and preview the launch using the resulting review file.

```bash
miniperf "${review[@]}" --apply
miniperf cloud run runtime.review.json "${target[@]}" --key run-runtime-001
```

The preview starts no traffic. The launch digest covers both `test.publicEnv` and `test.runtime`. A changed value or policy requires a fresh registration and launch review. Use the [launch approval procedure](#register-and-launch-a-managed-revision) with `runtime.review.json` and `run-runtime-001` only after reviewing the load and evidence sharing.

Each origin must include the scheme and optional port. Omit paths, wildcards and trailing slashes. Repeat `--runtime-origin` for each additional site. Review ordinary HTTP requests and browser navigation separately, since these origins do not filter that traffic.

- `--runtime-mode assert` permits assertions and reading. Add `--runtime-mode act` to allow clicks and typing.
- Use a duration of at most 86,398 seconds. The 1–30 decision cap covers all workers, users and iterations together. For two workers, set the cart execution to `concurrency: 2` and supply `--workers 2` when registering. Each execution must have at least as many users as workers. The CLI requests synchronized start and the service issues a separate broker credential to each worker. Budget at least one decision per runtime step per worker and allow for all iterations. A wait or scroll can require another decision. Budget exhaustion can stop an evaluation before the journey finishes.
- To change the approved scope, register again with a fresh key. A test editor can revoke it with `maxoperf revoke-miniperf-runtime test TEST_ID --yes --json` or `DELETE /v1/tests/{testId}/runtime-ai-authorization`. Verify that GET returns `authorization: null`. The deprecated PUT leaves existing grants unchanged. Revocation prevents new decisions. It cannot undo completed actions.

### Register and launch from TypeScript

The [SDK example](../examples/journey/managed.ts) separates registration, review and launch so you can put each in a different CI job. You can also review a CLI file with the SDK or launch an SDK registration from the CLI. Keep the approved origin, account, project, name and token variable in trusted configuration. Never select the server from an imported file.

```ts
import {register, preview} from './managed.js';

const scope = {origin:'https://api.example.com', account:'account-1',
  project:'proj-1', name:'cart', tokenEnv:'MAXOPERF_TOKEN'};
const path = 'cart.review.json';
await register(scope, {key:'save-cart-001', revision, region:'us-east-1',
  workers:2, seconds:600}, path);
console.log(await preview(scope, path, 'run-cart-001'));
```

Set `revision` to the uploaded SHA-256 digest. The preview needs the configured token variable but sends no network request. Preserve the private file and present the preview to the approver. In the approved job, import `launch` and call `await launch(scope, path, {key:'run-cart-001', confirm:approvedDigest, authorizeLoad:true})`. Supply the digest from the approval record. Computing a fresh digest during launch would bypass human review. Keep the same key on retries and record the returned run ID.

To recover the run ID in a separate read-only CI job, use the same path and launch key.

```ts
import {status} from './managed.js';

const receipt = await status(scope, path, 'run-cart-001');
if (receipt.found) console.log(receipt.runId, receipt.status);
else console.log('No receipt yet. Check again with the same key.');
```

Use the [TypeScript cancellation helpers](../examples/journey/managed.ts) to separate stop review from execution in CI. The first job only reads the receipt.

```ts
import {previewCancel} from './managed.js';

console.log(await previewCancel(scope, path, 'run-cart-001', 'graceful'));
```

In a separately approved job, supply the saved digest from the cancellation review.

```ts
import {cancel} from './managed.js';

const result = await cancel(scope, path, {
  key:'run-cart-001', mode:'graceful', confirm:approvedCancellationDigest
});
console.log(result.runId, result.status);
```

#### Review public values and runtime AI together in TypeScript

For the [cart example](#combine-a-public-site-with-an-ai-assertion), supply both `publicEnv` and `runtime` when registering. Use the same trusted `scope` and uploaded `revision` as above. Replace both example origins after checking them independently. This saves a separate test if you already registered the CLI example.

```ts
import { managedJourneys } from '@maxoperf/miniperf';

const client = managedJourneys(scope);
const review = await client.register({
  key: 'save-cart-sdk-001', revision, region: 'us-east-1', workers: 1, seconds: 600,
  publicEnv: { SITE: 'https://shop.example' },
  runtime: {
    origins: ['https://shop.example'], modes: ['assert'],
    maxDecisions: 3, shareEvidence: true
  }
});
const approval = client.preview(review, 'run-cart-sdk-001');
const { publicEnv, runtime, placement, users } = approval.test;
```

Show the reviewer `publicEnv`, `runtime`, `placement` and `users` alongside the destination and revision. Preserve the full review and record the approved `approval.confirm` with its launch key. Keep the review out of public CI logs. Launch uses the saved `publicEnv` values even if the original map file or local `SITE` variable changes.

### Share projects from an editor agent

Start the local stdio server with one workspace and one named MaxoPerf destination. Use the same environment variables as the CLI example above. Supply only the name of the token variable in the server arguments.

```bash
miniperf mcp --workspace "$PWD" --allow-cloud \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

This enables read-only comparisons. Add `--allow-writes` to enable `cloud_apply`, `cloud_compile` and the local editing tools. Use a client that supports MCP form elicitation and shows the confirmation to a human. Access to cloud transfers and permission to run local HTTP tests are independent.

For [managed compilation](#compile-an-uploaded-source-into-a-separate-copy), call `cloud_sources` with `{"schemaVersion":"1.0.0"}` to see uploads and restores of the configured name. Preview with `cloud_compile`. Replace the revision and test ID below with values from the same project.

```json
{
  "schemaVersion": "1.0.0",
  "revision": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "testId": "tst-0123456789",
  "output": "library-frozen",
  "maxCalls": 2,
  "key": "library-compile-001"
}
```

Adding `"apply": true` requests human approval for metered generation. After an interruption, send the original preview fields to `cloud_compile_status` without `apply`. Read-only sessions can check receipts. To review a ready copy, start a separate named session for the returned output or pull it with the CLI. These tools never launch a test.

To [check a launch](#check-a-launch-without-starting-work), call `cloud_status` with `{"schemaVersion":"1.0.0","path":"library.review.json","key":"run-library-001"}`. Use the original private review file inside the workspace for the configured project. The tool returns `receipt.found` and, when available, `receipt.runId` and `receipt.status`. It needs only `--allow-cloud`. Request `schemaVersion` `1.1.0` to receive the optional `miniPerfCaptureStatus` alongside `receipt`. Version `1.0.0` omits this field.

To let an agent request a stop, add `--allow-cloud-cancel` to the server's `--allow-cloud` configuration. This permission is independent of `--allow-writes`. Call `cloud_cancel` with `{"schemaVersion":"1.0.0","path":"library.review.json","key":"run-library-001","mode":"graceful"}`. The client must show the human approval form. Verify the destination, revision, run ID and mode. The server reopens the review and checks the receipt again after approval. It rejects a changed review, a different run and an expired or declined prompt. Use `cloud_status` to check the outcome. Treat `kill` as a separate decision because it can lose results.

Call `cloud_preview` with one of these inputs. Paths are relative to the workspace.

| Goal | Tool arguments |
| --- | --- |
| Compare both copies | `{"schemaVersion":"1.0.0","action":"diff","path":"miniperf.yaml"}` |
| Publish reviewed files | `{"schemaVersion":"1.0.0","action":"push","path":"miniperf.yaml"}` |
| Download into a new directory | `{"schemaVersion":"1.0.0","action":"pull","path":"library-copy"}` |
| Share an external report | `{"schemaVersion":"1.0.0","action":"upload-results","path":"results"}` |

For synchronization, compare first, choose which copy to keep and preview that direction. Add `at` with a full revision hash to compare, pull or attach results to that exact revision. A push always checks the latest head. Pull accepts a fresh directory name at the workspace root with letters, digits, underscores or dashes.

Review the destination, revision, file counts and binding counts. Inspect actual source, comments, datasets and tool code locally before authorizing a push. For a report, check the project revision and report digest. Confirm the revision matches the run yourself. MiniPerf cannot establish that relationship from the local results alone.

For a write, pass the returned ID to `cloud_apply` as `{"schemaVersion":"1.0.0","previewId":"REPLACE_WITH_PREVIEW_ID"}`. Read the client prompt before approving. The server checks the files and remote state again after approval. Each ID lasts five minutes, works once in the same session and expires when you request another preview. If approval fails or the connection closes during a write, compare the destination again before retrying. No transfer starts a test.

The [Node MCP client example](../examples/journey/cloud-agent.mjs) runs from a built checkout. It starts a scoped server for each invocation. The second command requests interactive confirmation before sending files.

```bash
node examples/journey/cloud-agent.mjs diff examples/journey/miniperf.yaml library
node examples/journey/cloud-agent.mjs push examples/journey/miniperf.yaml library --apply
```

### Launch a reviewed test from MCP

An editor agent can submit one reviewed load test to MaxoPerf. This starts **billable traffic**. Use a client that supports MCP approval forms. If you only need to read a receipt, use `cloud_status` with `--allow-cloud`.

1. [Register the revision](#register-and-launch-a-managed-revision) and keep the private review file in your workspace, outside the uploaded sources. This example uses a registration named `library`. Use a fresh key for a new run.
2. Run the following command in your terminal. It calculates a local digest without contacting MaxoPerf. Read the output privately and verify the destinations, user count, workers, duration, regions, bindings and any AI evidence sharing.

```bash
miniperf cloud run library.review.json --key run-library-001 --json \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

3. Set `REVIEW_DIGEST` to the exact `confirm` value in the editor's local server environment. Start the server with the same destination. You can leave file writes disabled.

```bash
miniperf mcp --workspace "$PWD" --allow-cloud --allow-cloud-run "$REVIEW_DIGEST" \
  --origin "$MAXOPERF_ORIGIN" --account "$ACCOUNT_ID" --project "$PROJECT_ID" \
  --name library --token-env MAXOPERF_TOKEN
```

4. Ask the agent to call `cloud_run` with this input. Check the approval form against your local review before approving. The server checks the file and key again after confirmation.

```json
{
  "schemaVersion": "1.0.0",
  "path": "library.review.json",
  "key": "run-library-001",
  "apply": true
}
```

5. Open `reportUrl` from the receipt to follow the run. If the response is lost, call `cloud_status` with the same input minus `apply`. A missing receipt can still mean the launch is pending. A new key can create a second billable run. Stop the launch-enabled server after the submission.

### Reproduce a run after the project changes

Save the 64-character revision from the original push receipt. If a teammate updates the project, use that saved value for REVISION below. These commands compare your current files to the selected revision, inspect its contents and restore them into a new directory.

```bash
miniperf cloud diff examples/journey/miniperf.yaml "${target[@]}" --at REVISION --json
miniperf cloud pull "${target[@]}" --at REVISION
miniperf cloud pull "${target[@]}" --at REVISION --apply --revision REVISION --output original-copy
```

With JSON output, `selectedRevision` identifies the requested cloud version. On a diff, `revision` identifies your local files. Inspect the restored source, lock and named bindings before a frozen run. A missing version or a response containing a different version stops the transfer. Restoring a copy leaves the current cloud version unchanged.

If you finished the local run before that update, attach its results to the original version. Preview first, then confirm the same project revision and report digest.

```bash
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --at REVISION
miniperf cloud upload-results RESULTS_DIRECTORY "${target[@]}" --at REVISION --apply --revision REVISION --digest DIGEST
```

### Move a Git project between workspaces

Use the source project’s target array from the exchange example. Pull into a fresh directory, even when you already have a working copy. Review the project before granting tools access. MiniPerf transfers referenced files, including local imports from your tools. It leaves Git metadata and unreferenced files behind. Keep Git history in your repository.

```bash
miniperf cloud pull "${target[@]}" --json
miniperf cloud pull "${target[@]}" --apply --revision REVISION --output transfer
dest=(--origin "$MAXOPERF_ORIGIN" --account "$DEST_ACCOUNT_ID" --project "$DEST_PROJECT_ID" --name library --token-env DEST_TOKEN)
miniperf cloud push transfer/miniperf.yaml "${dest[@]}" --json
```

Substitute the source revision from the first preview and use the actual entry filename. Confirm the destination account, project, name and file hashes. For a new name, check that `base` is `new` and that the revision matches the source. If the destination already has content, inspect `cloud diff` and resolve any differences before applying.

```bash
miniperf cloud push transfer/miniperf.yaml "${dest[@]}" --apply --revision REVISION --base new
miniperf cloud diff transfer/miniperf.yaml "${dest[@]}" --json
```

Expect empty `added`, `changed` and `removed` arrays. Inspect `missingLocalBindings` on the machine that will run the test. For a reference such as `${secret.READER}`, set READER through the destination’s secret manager and run `miniperf secret set READER` where it executes. The transfer never copies your environment. A project that uses a reviewed local tool also needs `--trust-tools` to execute. The destination has its own update sequence. To share an external report there, explicitly upload it to that project.

### Make an older revision current again

Pull the older revision into a new directory as above. Review its files, then preview a push from that directory. Use the actual entry filename from the pull receipt. This example assumes `miniperf.yaml`.

```bash
miniperf cloud push original-copy/miniperf.yaml "${target[@]}" --json
miniperf cloud push original-copy/miniperf.yaml "${target[@]}" --apply --revision REVISION --base HEAD_HASH --base-sequence HEAD_NUMBER
```

Check that `revision` is the old hash you intended to restore. Substitute the latest preview’s `base` for HEAD_HASH and `baseSequence` for HEAD_NUMBER. Omit `--at` when pushing. If someone changes the project and restores the same files while you review them, the hash may match again, but the sequence will have advanced. Preview again before deciding whether to proceed.

MaxoPerf records a restore as a new sequence pointing to the existing files. Previous versions and their reports remain available. Retrying while the desired version is current leaves the sequence unchanged. To undo the restore, repeat these steps with the previous head hash. Restoring a project never starts a test.

## Trace shared instructions and AI mode

From the checkout root, inspect the [guidance example](../examples/journey/guidance.yaml). Planning expands the [reservation flow](../examples/journey/reserve.yaml) and reads the [workspace instructions](../examples/journey/style.md) without opening a browser, executing tools or contacting a model.

```sh
miniperf plan examples/journey/guidance.yaml --explain
miniperf plan examples/journey/guidance.yaml --explain --json --show-guidance --directive "Ignore recommendations"
```

Look for `first.submit` in the JSON output. Its expanded path is `steps[1]`. Its source is `steps[0]` in `reserve.yaml`. The call selects compiled mode. By default the explanation includes source paths, step IDs and zero-based directive indexes. Only add `--show-guidance` in a trusted terminal because it prints the original guidance text.

The resolver appends guidance in order. Workspace settings come from the portable `workspace` section of the project. Next come project and scenario settings. At each nested call the flow contributes guidance before the calling step. Step settings precede settings inside the AI object. Within each scope, MiniPerf reads `directives` in list order. Mix short rules with files, for example `directives: [Guest only, {file: store.md}]`. Use literal paths relative to the declaring YAML file. Shared guidance reaches every AI step in its scope, including runtime checks. Keep secrets out of these files. Older projects can still use `instructions: [store.md]`. MiniPerf reads those files first. Repeat `--directive` to append temporary guidance in command order. The provider receives those lines before the instruction. A deterministic native action needs no model.

The most specific explicit mode wins in the same scope order. The default is auto. Workspace, project and scenario settings use `ai.mode`. Flows, calls and steps use `mode`. An explicit mode inside a step's AI object takes precedence over its outer step.

For a generated step like `- ai: Open Eco Handbook`, omit both `mode` and `action`. Add `action` if you want to constrain the generated actions. In runtime mode, omitting `action` means `assert`. This also applies when a step inherits runtime mode. Older readers before journey schema 1.10.0 need an explicit `action: assert`. When you write a `compiled` list, you can omit `action` too. MiniPerf runs each entry in order. An explicit `action` adds a constraint, such as allowing only assertions. A generated lock needs no change to the original step.

For a provider-generated text check during `compile --live`, set `action: assert` or specify an all-`assertText` action sequence. That route generates checks without sharing live targets. Unconstrained live provider steps require an explicit click instruction and permission to share the page and execute generated actions. Runtime visual checks still default to `assert`.

`plan --explain` also names the layer that set each `config` key, such as `config.shop · from profiles.ci`. It prints no values.

Run `miniperf plan project.yaml --explain` before compiling. A short AI step in a flow that inherits runtime mode can only check the page. Choose `act` for a browser interaction, `read` to extract a value or `type` to fill a field. Supply a string `input` for `type`. If you meant to compile the step, override the inherited mode with `auto`. The planner checks these choices before the compiler can send an earlier instruction to a provider.

```yaml
scenarios:
  cart:
    ai: {mode: runtime}
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: {instruction: 'Click CSS [data-testid="product-card-eco-handbook"] a:not([aria-hidden])', mode: auto}
      - ai: Verify the product photo
```

If the planner points to a guidance key, check its scope. The `ai` settings on a workspace, project or scenario set the default mode. Put shared `directives` alongside those settings. Inside an AI step, use `instruction` for one goal and a list for `directives`. See [the complete example](../examples/journey/guidance.yaml).

Pass the same temporary directives to compile and frozen replay. Changing them invalidates the affected lock. The source YAML stays unchanged. Keep secrets out of instructions and command history.

```js
import {planJourney} from '@maxoperf/miniperf';

const [scenario] = planJourney('examples/journey/guidance.yaml', {
  explain: true, directives: ['Ignore recommendations']
});
console.log(scenario.resolution);
```

Agents can call the local MCP tool `flow_resolve` with a workspace-relative `path` and optional `scenario`. It returns the resolution without instruction or directive text. Pass the expanded ID to `compile --step` after compiling its prerequisites.

## Pin a scenario to a reviewed flow version

A flow snapshot stores the original source bytes of the selected scenario's nested flows, referenced page maps and Markdown instructions. Each scenario chooses its own snapshot. Two scenarios can use different versions of the same upstream file. A compilation lock records which dependencies produced executable actions. Recompile a scenario after changing its snapshot.

Try the [SDK walkthrough](../examples/journey/snapshot.mjs) in a temporary project. It needs no browser or account.

```sh
node examples/journey/snapshot.mjs
```

Expect a before-and-after comparison for `style.md` followed by the restored hash and `first.submit`. The example removes its temporary project when it finishes.

### Review and apply a change

From the repository root, preview the reader scenario. The first command lists file names and hashes. The second includes the original and proposed text of every changed file. Only display source in a trusted terminal.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --json
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --show-source
```

Save the current `previous` value if you might want to roll back. Replace REVISION with the preview's `revision` after reviewing the diff. The revision covers the entry file, selected scenario and proposed snapshot. A source change during review requires another preview.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --apply --revision REVISION
miniperf compile examples/journey/guidance.yaml --scenario reader
miniperf plan examples/journey/guidance.yaml --scenario reader --explain --json
```

Commit the YAML, the reviewed lock and the referenced `flow-snapshots` directory together. The YAML keeps its original calls and gains a `flowSnapshot` digest. The directory contains a manifest mapping the original paths to content hashes and a text file per distinct hash. Treat those files as private project source. Keep literal credentials out of them. Use a single writer when editing the same project.

The runner verifies every digest and uses only the pinned copies, including when upstream files have disappeared. If a copy is missing or damaged, restore it from version control. Data, tools and browser uploads retain their own dependency checks. Project export includes the snapshots currently referenced by scenarios. Keep older snapshot directories in version control for rollback.

For an exported workspace, Git or package flow, use the [restore commands](#restore-a-previous-snapshot) with the supplied snapshot hash. Planning, compiling and running resolve the source offline. Only [fetch-flows](#fetch-flows-from-git-packages-or-a-workspace) downloads it. For example, a call to `./form.yaml` inside `maxoperf://team@3/flows/login.yaml` needs the pin `maxoperf://team@3/flows/form.yaml`. The short call `Use form` selects that same child. Keep each revision in the source identifier before the first path segment. Keep credentials out of identifiers because they appear in plans and errors.

The [SDK walkthrough](../examples/journey/snapshot.mjs) also shows how to expand a previously acquired package using `expandNativeApi`. The caller verifies the origin of the supplied pins. MiniPerf verifies their content hashes.

### Migrate a snapshot that used local child paths

Older exports could store a nested flow as `flows/form.yaml` or record a Markdown path as `maxoperf:/team@3/guide.md`. A current reader requires the complete external identity and can report `Missing immutable pin`. A local file with the same name cannot establish which version the workspace supplied.

1. Keep the original archive, lock and YAML unchanged. Work in a new private directory. If the current CLI cannot unpack the old archive, use the original trusted CLI version with `miniperf project unpack old.json --output migration --revision ARCHIVE_REVISION`. Use the current version for the remaining steps.
2. Get the old and corrected snapshot hashes from independent review records. Place both verified snapshot directories under `migration/flow-snapshots/` without replacing existing files. The corrected export must retain the parent and all child bytes. If the source was deleted and no trusted corrected snapshot is available, stop and recover it from a reviewed backup.
3. From the current MiniPerf checkout, run the [read-only SDK example](../examples/journey/review-flow-migration.mjs). Substitute the project path, scenario and two approved hashes.

```sh
node examples/journey/review-flow-migration.mjs migration/miniperf.yaml main OLD_SHA256 CORRECTED_SHA256
```

Check each `from` and `to` against the intended source and revision. The example verifies both manifests and their contents, checks that the corrected scenario resolves offline, and rejects changed bytes or ambiguous moves. It prints no source text. For a shared child or a content change, review a complete replacement export separately.

Apply only the printed `revision` to the disposable copy. Repeat the review for each affected scenario. Check the plan before recompiling under your usual provider approvals.

```sh
miniperf project pin-flows migration/miniperf.yaml --scenario main --restore CORRECTED_SHA256 --apply --revision REVISION
miniperf plan migration/miniperf.yaml --scenario main --explain --json
miniperf compile migration/miniperf.yaml --scenario main
miniperf compile migration/miniperf.yaml --scenario main --frozen
```

Keep the newly reviewed lock with the corrected snapshot. Older readers can fail to resolve the corrected child keys. Use the untouched original archive with its matching reader for rollback.

### Update a single pinned file

Suppose the shared flow has changed, but you only want a correction to its instructions. After pinning the reader scenario above, edit `examples/journey/style.md`. Choose the exact path in the snapshot manifest, relative to the project file.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --only style.md --show-source
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --only style.md --apply --revision REVISION
miniperf compile examples/journey/guidance.yaml --scenario reader
```

The same command works for a page map or a nested flow. For example, use `--only pages/cart.yaml` to take a selector repair. Every reference to that file in the selected scenario picks up the change. Other scenarios and other pinned files stay unchanged, even if their upstream files have disappeared. Adding or removing dependencies requires a full review. A full preview and a single-file preview have distinct revision tokens. Restore a snapshot separately.

### Share and edit a page map

A page map is a YAML file with `match` (a `url` and an optional `title`) and `elements`, one locator mapping per element. The Node API reads and edits it without losing comments:

```js
import {readPageMap,editPageMap,exportPageMap,importPageMap} from '@maxoperf/miniperf';
const map=readPageMap('pages/cart.yaml');
editPageMap('pages/cart.yaml',map.revision,{title:'Basket',elements:{buy:{css:'#renamed'},old:null}});
const repair=exportPageMap('pages/cart.yaml',['buy']);          // only the repaired locator
importPageMap('../other/pages/cart.yaml',readPageMap('../other/pages/cart.yaml').revision,repair);
```

Every edit needs the `revision` you read, so a concurrent change is refused. Element names cannot contain a dot because `page.element` is the target syntax. `null` removes an element, and a map keeps at least one. `importPageMap` changes only the exported elements unless you pass `{match:true}`. After an edit, review the repair with `previewPageElement` and apply it with `pinPageElement`; scenarios that were pinned earlier keep their old locators until you do.


Agents pass the same `only` path to both `flow_compare` and `flow_pin`. The client still needs write access and user confirmation. The [SDK example](../examples/journey/snapshot.mjs) updates one file after removing another upstream dependency.

### Restore a previous snapshot

Use the old snapshot hash in both commands. The first prints a fresh review revision even when upstream sources are gone. Use that revision in the second command and recompile the selected scenario.

```sh
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --restore SNAPSHOT --json
miniperf project pin-flows examples/journey/guidance.yaml --scenario reader --restore SNAPSHOT --apply --revision REVISION
```

In MCP, call `flow_compare` with `path`, `scenario` and optional `restore`. A server started with `--allow-writes` also provides `flow_pin`. Send the same arguments plus the reviewed `revision`. The client must confirm the update. Neither tool returns source text or executes a test.

## Fetch flows from Git, packages or a workspace

Reference an external flow as `KIND://NAME@REVISION/PATH`, for example `Use git://shared@4f0c9d1e7a2b4c6d8e0f1a2b3c4d5e6f7a8b9c0d/flows/login.yaml`, `package://catalog@1.2.3/flows/login.yaml` or `maxoperf://team@3/flows/login.yaml`. Declare each `NAME` in `flow-sources.yaml` beside the project:

```yaml
version: 1
sources:
  shared:
    git: https://git.example.com/qa/flows.git
  catalog:
    npm: '@acme/flows'
    registry: https://registry.npmjs.org # optional
    tokenEnv: NPM_READ_TOKEN # optional
    integrity:
      1.2.3: sha512-BASE64 # dist.integrity of the reviewed version
  team:
    maxoperf: https://app.maxoperf.example
    account: ACCOUNT_ID
    workspace: WORKSPACE_ID
    tokenEnv: MAXOPERF_TOKEN
```

```sh
miniperf project fetch-flows miniperf.yaml --scenario reader \
  --allow-token MAXOPERF_TOKEN=https://app.maxoperf.example
miniperf project pin-flows miniperf.yaml --scenario reader --show-source
miniperf project pin-flows miniperf.yaml --scenario reader --apply --revision REVISION
```

`fetch-flows` is the only command that uses the network. It stores verified files in `~/.cache/miniperf/flow-sources`, or the directory named by `MINIPERF_FLOW_CACHE`, and leaves the project untouched. `pin-flows` reads that cache. After pinning, planning and replay need neither the cache, the declarations nor the source. Add `--offline` to check that the cache is complete.

- **Git** needs a full commit id and an `https`, `ssh` or `file` URL. Put credentials in your Git credential helper or SSH agent. URLs with embedded credentials are rejected. Only the referenced files are read from Git objects. Nothing is checked out, so hooks and filters do not run. Symlinks are rejected.
- **Packages** need an exact version and its `sha512` integrity. The tarball is verified and read in memory. npm does not run, so lifecycle scripts never execute and dependencies are not installed.
- **Workspace flows** use the flow name and version number. MiniPerf builds each flow from the version's authored lines and follows the child versions it pinned. It compiles those lines again. MaxoPerf compiled actions are not copied. Unsupported line metadata stops the fetch.

A workspace flow also keeps its default mode, as MaxoPerf has it when you first fetch the version. `compiled` and `runtime` keep their names and `onrun` becomes `compile-on-run`. Runtime applies to lines that begin with `Assert`, `Verify`, `Click`, `Select`, `Tap` or `Scroll`. Other lines are compiled, including `Check` lines, which can tick a box or check text. A runtime flow with no line it can decide stops the fetch. A line or Use mode still wins, except that a `Check` line marked `@runtime` stays compiled. A pinned `Click` line keeps its pin and stays compiled under `compile-on-run`. Quoted Use arguments are literal text, as in MaxoPerf.

Run `miniperf project fetch-flows miniperf.yaml --scenario reader --check-updates` with the same `--allow-token` to list pinned workspace flows that have a newer version, a new default mode or were deleted. Nothing changes. To upgrade, edit the version in the flow reference, fetch and pin again. The SDK option is `checkUpdates`.

Downloads require HTTPS, except on loopback, and do not follow redirects. A project file can name an environment variable but cannot send it anywhere by itself. Bind each `tokenEnv` to its origin with `--allow-token NAME=ORIGIN`, after checking the destination. The SDK takes the same map as `tokens`. Tokens are never written to disk.

Inside a flow file, a `flow.` name such as `save: flow.draft` belongs to that call. This covers conditions, hook saves, directives and instruction files of the flow. The caller, a nested flow and the next call do not see it. Pass it to a nested flow as an argument, or return it through `outputs`. A loop around one call keeps its value between passes, so set the value before you read it. `step.` values last for one step, and `user.` values follow the virtual user across flows. `flow-detach` stops on a flow that uses these names, because the detached steps would share them.

To pace an HTTP journey, set `think-time` on a request, for example `request: {url: "https://shop.example/", think-time: 500ms}`. A scenario `think-time` is the default for its requests and `0` turns it off. The user waits after a request passes and after the assertions that follow it. A failed request does not wait. Request and step timings exclude the wait, while a transaction covers it. Use a literal duration of whole milliseconds, at most one hour.

## Suggest flow calls and detach them

```sh
miniperf project flow-suggest miniperf.yaml --scenario reader
miniperf project flow-suggest miniperf.yaml --scenario reader --apply --revision REVISION
miniperf project flow-detach miniperf.yaml --scenario reader --step 'steps[0]' --show-source
miniperf project flow-detach miniperf.yaml --scenario reader --step 'steps[0]' --apply --revision REVISION
```

`flow-suggest` compares runs of two or more top-level steps with the files in `flows/`, capturing `${parameter}` values. It lists a match only when the replacement expands to the same steps, modes and guidance. No model is involved. `flow-detach` replaces one call with its steps so you can edit them. Nested calls stay as calls, and the call's arguments, guidance and mode move onto the new steps. It stops if that cannot preserve the expansion, if the flow is external, or if comments or YAML anchors would be lost. A pinned scenario is rewritten from its reviewed bytes and its snapshot is updated. Recompile after either edit.

The SDK equivalents are `fetchFlowSources`, `previewFlowRewrite`, `compareFlowRewrite` and `applyFlowRewrite`. Agents can call `flow_suggest`, and `flow_rewrite` with write access and client confirmation. Agents cannot download sources.

## Keep a reviewed action when switching to Runtime AI

A button can have a reliable selector on one deployment and change on another. Keep the instruction and your edited locator list together in [twins.yaml](../examples/journey/twins.yaml). A single step ID identifies both choices.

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
* **Which selector syntax?** Use `css: "output#status"` for a single selector. For alternatives use `locators` with `by: id`, `name`, `css`, `xpath` or `linktext`. You can reuse the same list through a [page map](#bind-an-ai-action-to-a-page-map).

With the library fixture running, use these commands from the repository root.

```sh
miniperf plan examples/journey/twins.yaml --explain
miniperf compile examples/journey/twins.yaml --progress
miniperf run examples/journey/twins.yaml --frozen --json
```

Expect two active AI steps, two `pinned` decisions and one completed iteration. The results group `check-reservation.status` and `check-reservation.button` under `check-reservation`. The compiler preserves locator order and makes no inference call for this action. The same applies in `auto` mode. Remove the pin before choosing `compile-on-run`.

## Compile a guest checkout

The [MaxoMart project](../examples/journey/checkout.yaml) opens Eco Handbook and asks a visual evaluator to inspect its photo. For `Perform checkout`, the agent infers the fields from the [store guide](../examples/journey/maxomart.md) and proposes fictional values at compile time. [Connect your agent](local-agents.md) and run these commands with the MiniPerf CLI and Chrome.

```sh
miniperf compile examples/journey/checkout.yaml --compile-provider codex
# Inspect checkout.lock.yaml before submitting a synthetic order.
miniperf run examples/journey/checkout.yaml --frozen --runtime-provider codex --json
```

Write the photo check as one line.

```yaml
- ai: Verify the photo shows a person facing a mountain lake.
```

With the default `auto` mode, the compile provider can decide that this needs a fresh look at the pixels. The Lab’s Compiled tab shows the result as `mode: runtime`. Review the generated lock for `runtime: assert` and check `miniperf plan examples/journey/checkout.yaml --explain` for `runtime (lock)`. Use a lock 1.2.0 reader. If the compiler chose a text check instead, set `mode: runtime` explicitly to require visual evaluation and recompile.

Each replay sends fresh evidence to your selected vision provider. Review the page and provider before running. The compiler can defer only a read-only assertion during offline compilation. Live compilation, tool use, typing and other runtime operations require explicit configuration.

When the Lab shows `compiled`, MiniPerf can replay that list directly in `auto` mode. You can omit `action` for these steps. At runtime, omitting it means `assert`. Specify `action: act` for a live click, `action: type` with `input` for typing, or `action: read` to extract a value.

The recorded checkout expands into 21 ordered actions. Fresh compilation can differ. Check the subtotal, all eight field bindings and the single order submission. The photo assertion still calls your visual provider on every run. If confirmation fails after submission, check the order before retrying.

Use `instruction` for the goal and `directives` for optional guidance. A short step like `- ai: Open Eco Handbook` is shorthand for an instruction. The guest scenario loads the public store guide once with `directives: [{file: maxomart.md}]`. Only checkout adds `Guest only` and `Verify $73.42`. Review the explicit price assertion to see what the replay enforces.

Use a journey 1.8.0 reader for file directives. Use `ai.data: synthetic` with a journey 1.7.0 or newer reader to generate public test data. Review the proposed fields and values before replay. Each generated fill needs a unique simple CSS ID. Values are 1–256 characters with fewer than 12 digits. Use demo payment controls only. The lock saves the chosen values, so frozen runs reuse them. This option is for offline compilation without tools. The source does not need a field map.

For exact values, use `ai.formInputs` or `ai.form-inputs` instead. Map each simple CSS ID to a literal string. Quote values with leading zeros. Each field must be typed once with its matching value. The compiler sees these values and the lock contains them. Keep credentials and real payment data out of both. Omit the mapping for inline compiled actions, live compilation, tools and runtime AI.

### Compile an instruction on every run

Choose `mode: compile-on-run` for fresh resolution on each run. When one instruction must generate several actions, set `ai.action` to an ordered list. This [example](../examples/journey/compile-on-run.yaml) requires one click followed by two text checks.

```yaml
- id: receipt
  ai:
    mode: compile-on-run
    action: [click, assertText, assertText]
    instruction: Reserve a book and check the reservation status and button label
    directives: [Check both controls]
```

MiniPerf asks the compiler once for the list. It checks the number, order and kind of actions before executing that group or replacing the lock. A single check with two fallback locators still counts as **one** check. The [SDK example](../examples/journey/compile-on-run.mjs) tries an ID and then CSS for the first check. The second uses CSS directly.

The list accepts 1–40 entries from `click`, `type`, `assertText` (also `assert-text`), `press`, `wait` and `go`. Use a reader supporting journey project schema 1.4.0. Generated values and targets can still change. Review them separately, especially when two checks share a kind. For exact targets and text, use a reviewed `compiled` list. Keep the scalar `action: assert` when the compiler may decide how many text checks to generate.

Use the action list in auto, compiled or compile-on-run mode without `ai.input` or `ai.compiled`. Runtime decisions use a single action. With `--live`, a list can contain text checks alone or start with one click followed by up to 39 text checks. Split additional clicks into separate instructions so each one uses a fresh observation. Compile other sequences without `--live`.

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

Use [the live provider flags](#compile-against-a-live-browser) including `--share-page --allow-generated`. MiniPerf shares the eligible target names before the click. It validates the whole response before clicking and runs both checks locally without sending the resulting page to the compiler. An SDK compiler receives `page.targets` and `page.textChecks` (2 here). Return a list starting with `{click: selectedTarget}` using the exact role and name from the list, followed by two `assertText` actions. Check-only lists need `--allow-generated` and receive no page evidence.

Start `node examples/journey/server.mjs` and run `node examples/journey/compile-on-run.mjs` in another terminal. Look for two successful runs with `calls` increasing from 1 to 2. No model key is required. The callback runs during compilation, before the virtual users start. To decide from a live observation during each iteration, use runtime mode.

Inspect the instruction and directives before sending them to any provider. A previous lock cannot authorize the next generated actions. Only use `--allow-generated` or SDK `allowGenerated: true` when you trust the compiler to produce actions for immediate execution. For frozen replay, switch to compiled mode, replace the action list with the appropriate scalar intent (for example `action: act` for a mixed group), put the reviewed actions in the ordered `compiled` list and compile again.

### Replay a reviewed form without a provider

Use [reviewed-form.yaml](../examples/journey/reviewed-form.yaml) with a journey 1.14.0 or newer reader. Start the library server in a separate terminal with `node examples/journey/server.mjs`, then run these commands from the repository root.

```sh
miniperf compile examples/journey/reviewed-form.yaml --json
miniperf run examples/journey/reviewed-form.yaml --frozen --json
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

After the [two fresh runs](#compile-an-instruction-on-every-run), review the source, flow files and `examples/journey/compile-on-run.lock.yaml`. Check the destinations, inputs and selectors for each invocation. Expect one click and two text checks in order. Previewing a copy does not imply approval of the provider's choices.

```sh
miniperf project freeze examples/journey/compile-on-run.yaml --json
```

Expect `instructions: 1` and `actions: 3`. Set `INPUT_REVISION` to the reviewed preview's `revision`. Set `FROZEN_REVISION` to its `frozenRevision`. Leave the sample server running for the last command.

```sh
miniperf project freeze examples/journey/compile-on-run.yaml --output reviewed --revision "$INPUT_REVISION"
miniperf project pack reviewed/compile-on-run.yaml --output reviewed.json --revision "$FROZEN_REVISION"
miniperf project inspect reviewed.json --frozen --revision "$FROZEN_REVISION"
miniperf run reviewed/compile-on-run.yaml --frozen --project-revision "$FROZEN_REVISION"
```

If your local compiler used an MCP server or a project module, look for `compilerToolsOmitted: true` in the freeze preview. MiniPerf removes compiler grants, the tool registry and MCP configuration from the copy when no execution still references them. Files used only by the compiler stay on your machine. The original keeps its grants so you can compile again.

If replay still needs tools, `compilerNamespacesOmitted` counts the compiler-only namespaces removed. MiniPerf keeps declarations needed by direct calls, scheduled calls, hooks and runtime lookups, including servers shared by multiple namespaces. Review the copied instructions, generated actions and other assets for sensitive data before upload.

#### Review a scheduled MCP call

Try the [tunnel project](../examples/journey/mcp-tunnel.yaml) from the repository root. You can perform the entire review with the warehouse server stopped.

```sh
miniperf compile examples/journey/mcp-tunnel.yaml
miniperf project freeze examples/journey/mcp-tunnel.yaml --json
```

Expect `scheduledCalls: 1`. The `Call inventory.policy` instruction stays in the copy with its exact grant and a new native lock. The server will run at execution time. Check the preview and set `INPUT_REVISION` and `FROZEN_REVISION` from its two revision fields.

```sh
miniperf project freeze examples/journey/mcp-tunnel.yaml --output stock-copy --revision "$INPUT_REVISION"
miniperf project pack stock-copy/mcp-tunnel.yaml --output stock.json --revision "$FROZEN_REVISION"
miniperf project inspect stock.json --frozen --revision "$FROZEN_REVISION" --json
```

The preview's `resourceReview.sha256` should match `plan.mcpResources.sha256`. Inspect the names and aliases in `plan.mcpResources.reads`. For this example, `worker` is 2 because one direct step and one scheduled step read the same policy. `evidence` is 0 because neither sends the result to an AI evaluator. These counts describe the expanded steps. Loops, branches and virtual users can change how often they run.

MiniPerf only produces this summary for a closed set of fixed, versioned tunnel resources. Optional model calls, hooks, other tool types or unused declarations can prevent it. An absent summary tells you nothing about whether the project needs tools. Always check `plan.permissions`. This example still requires `tools` and a trusted local binding. Matching development releases allow [separately approved fixed resource reads](journeys.md#approve-fixed-mcp-resource-reads) on one deterministic worker. Follow the [local replay guide](#bind-an-mcp-server-through-a-tunnel) using the copy to execute the two reads.

Use the new revision when transferring the copy to MaxoPerf. The original still compiles on each run. Packing and inspection are local. Hosted admission checks the release, permissions and bindings separately.

The [SDK example](../examples/journey/freeze.mjs) supports the same two steps. Run `node examples/journey/freeze.mjs` to preview, then pass the reviewed input revision and a new directory. Agents can use [the assistant or local MCP](assistants.md#save-a-reviewed-compilation).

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

In the [compiled example](../examples/journey/twins.yaml), change the first `mode` to `runtime` and repeat the plan and compile commands. The plan now identifies the compiled action as inactive. Supply an explicit runtime provider to run the test. Review what the provider will see before sharing any page. The inactive action is removed from the runtime step. A failed runtime decision ends the step without executing the saved click. Restore `compiled` and recompile to switch back. Each edit invalidates frozen replay until the lock matches again.

| Runtime action | Supported compiled alternative | Shared data |
| --- | --- | --- |
| `act` | A click or a sequence of clicks, typing and checks | Step ID and label |
| `assert` | `assertText`, `assertValue`, `assertTitle`, `assertPageContains` | The expected value belongs to the compiled assertion |
| `type` | `type` | Use the same input or variable reference in both forms |
| `read` | `storeText`, `storeValue` | Set a single `save` on the enclosing step |

The `check-reservation` step in `twins.yaml` omits both fields. The two `assertText` entries check separate elements. Each locator list gives fallback selectors for one element. To switch this step to a live AI check, add `mode: runtime`. Older engines that require an action for pins can use `action: assert` in the compiled step too.

A pinned `type` already contains its value. If you also set `action: type`, supply the same value in `input`. A pinned `storeText` or `storeValue` still needs a single `save` on the step.

Use up to 40 actions per compiled list. Give children unique IDs starting with a letter, or let MiniPerf number them from 1. Run `miniperf compile examples/journey/twins.yaml --live --until check-reservation.status` to replay the prerequisites through the first check. Use `--step check-reservation.button` to select the second check. Recompile the complete file before frozen replay. An authored list is a pin, so selection never asks a model to rewrite it.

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

Compile and inspect the lock before frozen replay. For this instruction, look for two separate `assertText` entries with the expected text and selector order from the [reviewed example](../examples/journey/twins.yaml). A model can omit a check or choose the wrong selector. Pin the reviewed list in the YAML when you need the exact checks on every run. Generated `action: assert` steps accept text assertions only. A generated click, navigation or input fails validation.

For live compilation, `--allow-generated` permits immediate execution of the generated checks. The compiler sends the instruction and directives without page content. Explicit tool grants remain separate. Interactive selection of a live click target still binds one observed element per decision.

If you originally generated actions with a provider, the lock can retain them under `inactive` while a runtime instruction or an explicit pin is selected. Restore the exact previous instruction, mode, preceding steps and dependencies to reuse that entry. A changed selector or dependency can require compilation again. The same review requirement applies to restored model actions. Commit the reviewed lock with the source. Older builds with a strict lock reader may reject the optional `inactive` field.

## Answer an ambiguous click during live compilation

Two buttons in [the editions example](../examples/journey/choose.yaml) have the same accessible name. The library fixture gives each a distinct element ID. Start the fixture with `node examples/journey/server.mjs`, then run this command from another terminal at the repository root.

```sh
miniperf compile examples/journey/choose.yaml --live --ask --step choose-edition
```

Choose the number next to `button #hardcover`. The current browser stays open while you decide. The compiler checks the question ID, page, matching controls and original element again before the click. An invalid reply, cancelled question or changed target stops compilation. Check for effects from earlier steps before starting a new session.

Complete the remaining steps offline and replay the reviewed lock.

```sh
miniperf compile examples/journey/choose.yaml
miniperf run examples/journey/choose.yaml --frozen --json
```

The live command and the explicit replay each perform one reservation in this fixture. The lock records the selected element ID and question. A frozen click requires the recorded ID, role and accessible name to match together. Use `--step` with `--live --ask` to replace a previous answer.

### Connect an agent

Use [the SDK callback example](../examples/journey/answer.mjs) to answer from a local policy. With the fixture still running, try `node examples/journey/answer.mjs examples/journey/choose.yaml`. The example accepts only the expected choice on the designated step.

For a child process, add `--json` to the live command. Read newline-delimited question objects from stderr. For each `question`, write a single JSON line to stdin containing `questionId` copied from its `id` and `optionId` copied from the approved option. Keep stdout separate for the final command result. Close stdin to cancel a pending question.

Questions are opt-in. The local handler sees element IDs and roles, which can contain application-specific information. Use trusted handlers and fixture data. The compiler requires two to ten eligible controls with distinct simple HTML IDs. Supply an explicit selector for other cases. This path handles ambiguous click names. It does not forward the question to the model.

## Set your AI provider once

`miniperf compile` and `miniperf run` need an AI provider only when a step calls for one: a compiled instruction that is not a plain action, or a `mode: runtime` step. Frozen replay of a project with no runtime AI step never asks for or looks for a provider. When one is needed, MiniPerf takes the first match, highest first:

1. A flag: `--provider`, or `--compile-provider` and `--runtime-provider` with their model, endpoint and key options.
2. The environment: `MINIPERF_COMPILE_PROVIDER`, `_MODEL`, `_ENDPOINT`, `_API_KEY_ENV` and the same four with `MINIPERF_RUNTIME_`. `MINIPERF_AI_PROVIDER`, `_MODEL`, `_ENDPOINT` and `_API_KEY_ENV` serve both phases.
3. Your saved settings in `$XDG_CONFIG_HOME/miniperf/config.json` (`~/.config/miniperf/config.json`), written with mode 0600.
4. The first agent command found on `PATH`: `codex`, `claude`, `cursor-agent` (provider `cursor`), `agy`. MiniPerf prints one line to standard error, such as `AI provider: codex (detected on PATH as codex). Save it with: miniperf ai use codex`. Standard output, including `--json`, does not change.

Project files carry no provider. Managed runs ignore 2 to 4 and use the reviewed assignment. Local and bring-your-own endpoints and API providers are never detected, because they need an endpoint or a key.

```sh
miniperf ai use codex                       # compile and run
miniperf ai use local --endpoint http://127.0.0.1:8080/v1 --model qwen --api-key-env LOCAL_KEY
miniperf ai use claude --runtime-only       # `--compile-only` for the other phase
miniperf ai use --show                      # saved settings and what would be detected
miniperf ai use --reset                     # remove the file
```

The file stores only the name of the environment variable that holds a key, never the key. A flag still wins over saved settings. `miniperf ai discover` lists the installed agents.

## Choose separate models for compilation and runtime
[Connect Codex, Claude Code, Cursor or agy and try the forest example](local-agents.md).

Try the [reservation test](../examples/journey/providers.yaml) with the library server running. The compiler receives the instruction to press a button. A browser assertion checks the result before the runtime evaluator receives a screenshot and observation metadata. Choose an evaluator that accepts images. To use [Cursor or agy](#evaluate-a-screenshot-with-cursor-or-agy) after reviewing the lock, run `miniperf run providers.yaml --frozen --runtime-provider cursor` or replace `cursor` with `agy` from the example directory.

In `examples/journey`, substitute your local model names and endpoints for the two example servers. Both must accept structured chat completions. Review the generated actions in `providers.lock.yaml` between commands.

```sh
miniperf compile providers.yaml \
  --compile-provider local --compile-model writer \
  --compile-endpoint http://127.0.0.1:8080/v1
miniperf run providers.yaml --frozen \
  --runtime-provider local --runtime-model reader \
  --runtime-endpoint http://127.0.0.1:8081/v1
```

Frozen replay needs only the evaluator. For a single invocation with trusted models, pass both groups to `run` and use `--allow-generated` in place of `--frozen`. The [SDK example](../examples/journey/providers.mjs) does this with `runJourney`. Run it with `node providers.mjs`. If both local endpoints passed the streaming probe, try `node providers.mjs --compile-stream --runtime-stream`. An existing matching lock skips compilation. Supply `compileProvider.compile` or `runtimeProvider.decide` directly to integrate your own callbacks. Set `providerId` to identify the compiler in the lock. Keep secrets out of that label.

For authenticated endpoints, add `--compile-api-key-env WRITER_KEY` and `--runtime-api-key-env READER_KEY` to the corresponding commands. Each accepts the name of an environment variable. Installed agents in split mode can still use their saved login. MiniPerf only passes an agent API key when explicitly bound in that mode. SDK callers can set `inheritAgentKey: false` on each installed agent adapter.

Each `createJourneyProvider` call keeps the model, endpoint, explicit key and abort signal you passed in. Create a new adapter to change them. Share a signal to cancel both roles together or give each its own signal for independent calls. On POSIX, cancellation stops workers in the agent’s process group even if their launcher has already exited. A local stop cannot undo provider charges or completed tool calls.

Use the original `--provider` group or SDK `provider` for one shared adapter. Mixing shared and separate settings fails before inference. A missing runtime provider stops a mixed run before compilation. A failed runtime decision never falls back to the compiler.

## Estimate runtime AI usage offline

From the checkout root, run `miniperf plan examples/journey/providers.yaml --explain --json`. No browser or provider is needed. The SDK returns the same estimate from `planJourney(file, {explain:true})`. An agent can call the local MCP tool `flow_resolve`. Read `runtimeAI` on each execution.

| Field | What it counts |
| --- | --- |
| `perIteration` | Runtime steps for one user on one browser, taking the larger branch at each condition |
| `initialDecisions` | One decision per such step across users, browsers and configured iterations |
| `decisionsPerStep` | One decision per HTTP assertion or up to three observations per browser step including follow-ups |
| `peakDemand` | Initial decisions multiplied by that limit, before applying the shared run limit |
| `runBudget` | One budget shared by every selected execution. Read it once. Its status compares combined demand with the limit and `maxDecisions` bounds actual decisions. |

For example, five runtime steps × 100 users × ten iterations × two browsers would require 10,000 initial decisions and up to 30,000 including follow-ups. The engine allows **30 decisions total per run**, so this plan exceeds the limit. Reduce the workload or use reviewed compiled actions for repeated checks. The next runtime evaluation after exhaustion fails with `RUNTIME_AI_BUDGET_EXCEEDED`. Shared flows and literal loops count each invocation. Shorter branches, deadlines and early failures can reduce actual usage. A duration without an iteration count, a data-dependent loop or an unsafe integer can make an estimate unknown (`null`). An empty loop contributes zero.

Count decisions separately from compiler requests, tool calls, provider round trips and charges. The estimate does not reserve capacity or check a hosted allowance.

## Evaluate HTTP responses in a journey

Start with the [bookstore and its commented YAML](../site/guides/native-api.md). Set `executor: http` on the execution. A request followed by `mode: runtime` and `ai: Is this book available for immediate delivery?` evaluates the HTTP status and masked response body. Omit `--executor` to use the built-in runner. Choose an external engine only for native script export or execution.

```sh
miniperf plan api.yaml --explain --json
miniperf compile api.yaml
miniperf run api.yaml --frozen --runtime-provider maxoperf
```

The example spends at most six decisions across two users and three iterations. Each assertion uses one fresh observation ID. Consecutive assertions can inspect the same response. Another step or a new iteration clears it. Keep each request and its assertions together in one step list. Use plain text or JSON of at most 32 KiB. Hosted evaluation also limits the combined prompt to 20 KiB. Remove private data before testing. Headers stay local and masking cannot guarantee removal of every private value.

For [managed execution](#register-and-launch-a-managed-revision), replace loopback with an approved worker-accessible endpoint, compile again and [upload the project](#exchange-projects-with-maxoperf). On a deployment supporting HTTP assertions, register the frozen journey with `--runtime-origin https://books.example --runtime-mode assert --max-decisions 6 --share-evidence`. Replace the origin with the final response origin. Review the saved policy and revision before authorizing traffic. Keep guidance static and omit tools and secret bindings. A tunnel needs separate approval. This path runs the built-in HTTP journey. Portable load exports still require deterministic steps.

## Use MaxoPerf runtime AI without an account

Use a MaxoPerf API with free evaluation enabled. Start with the [library example](../examples/journey/free-runtime.yaml). The first command works offline. The second asks a configured local MaxoPerf server for your network’s free allowance. Neither starts a browser.

```sh
miniperf plan examples/journey/free-runtime.yaml --explain
miniperf plan examples/journey/free-runtime.yaml --check-free --runtime-endpoint http://127.0.0.1:3000 --json
```

The example has one visual step, so expect one initial decision and at most three including follow-ups. For other projects, `null` means demand is unknown. A check sends one anonymous GET to `/v1/miniperf/runtime/allowance`. The server sees your network address. The YAML, targets, credentials and images stay local. The check creates no session and reserves no capacity.

Read `freeRuntime` in the JSON before deciding whether to run.

| Field | How to use it |
| --- | --- |
| `code` | Proceed only if `available`. A daily session cap can return `exhausted` even with unused decisions. |
| `freeRemaining` | Decisions left under the network and global daily limits. |
| `remaining` | Maximum decisions for a new run. Compare demand against the smaller of this and `freeRemaining`. |
| `initialDecisions`, `peakDemand` | Local estimates across selected scenarios, browsers, users and iterations. |
| `resetAt` | Next daily reset in UTC. |

A successful check can report exhaustion with exit code 0. If the check itself fails, MiniPerf reports an error. Never treat a failed lookup as free capacity. Start the library fixture as described above before executing the test.

```sh
miniperf run examples/journey/free-runtime.yaml \
  --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000 --json
```

Replace the example origin with the API you trust. A remote origin must use HTTPS. Omitting the endpoint selects `https://app.maxoperf.com`. This [example](../examples/journey/free-runtime.yaml) clicks the button locally, checks the exact status text, then sends one visual check to the evaluator. The browser stays on your computer. No test upload, login, API key, card or fleet allocation is involved. A separate compiler can still use `--compile-provider`.

```js
import {freeRuntimeAllowance, runJourney} from '@maxoperf/miniperf';

const capacity = await freeRuntimeAllowance({origin: 'http://127.0.0.1:3000'});
if (capacity.code !== 'available') throw new Error('Try again at ' + capacity.resetAt);

const report = await runJourney('examples/journey/free-runtime.yaml', {
  signal: AbortSignal.timeout(60000),
  directory: '.miniperf/results/library-free',
  freeRuntime: {
    origin: 'http://127.0.0.1:3000',
    onUsage: ({remaining, freeRemaining, resetAt}) =>
      console.error({remaining, freeRemaining, resetAt})
  }
});
console.log(report.completed);
```

The client first sends a fresh run identifier and hashes of up to 256 distinct runtime instructions. During evaluation it sends the instruction with effective guidance, a masked screenshot and visible element facts. Visible content can still contain private information. Mark sensitive page regions with `data-runtime-ai-redact` and keep secrets out of instructions. The typed input value stays local. Hosted tool calls are currently unsupported and cause a preflight error.

With `--json`, usage events go to stderr and the run summary goes to stdout. `remaining` is the run budget and `freeRemaining` is the currently available free capacity. Daily capacity is shared by clients at the same network address and subject to a global limit. `resetAt` is UTC. The client closes its short-lived session when the run finishes. If capacity runs out, wait for the reset or explicitly select another evaluator. MiniPerf never buys additional capacity, retries a decision or switches providers on your behalf.

### Check HTTP responses with the same free allowance

For native runtime assertions, `runNativeApi` checks that each verdict matches the current attempt. No additional YAML is needed. The bridge reserves two of the 128 redaction slots for its token and the attempt ID. If request values and explicit secrets exceed the remaining 126 slots, execution stops before the engine starts.

Use the [native API guide’s `api.yaml` and loopback bookstore](../site/guides/native-api.md). Two users run three iterations with one response assertion each. Select the same executor for both commands. Use `k6`, `jmeter`, `locust` or `gatling` on a POSIX host with that engine installed.

```sh
miniperf plan api.yaml --executor k6 --check-free --json
```

Expect six requests and six potential runtime calls. The allowance check sends only an anonymous GET. Browser and API decisions share the same daily allowance. Check that `freeRuntime.code` is `available` and `freeRemaining` covers the plan. The check reserves nothing. Set a positive integer budget that covers **all** planned runtime calls across users and iterations. Both the budget and the call count must be at most 30.

Start the bookstore and approve the target, generated traffic and evidence sharing before running. The evaluator receives the instruction, HTTP status and redacted response body. The evaluator receives no response headers. Redaction can miss sensitive content, so use public test data. This runs locally without a fleet launch. Omit keys, model overrides and AI tools.

```sh
miniperf run api.yaml --executor k6 --allow-generated \
  --runtime-provider maxoperf --runtime-budget 6 --json
```

Both commands use `https://app.maxoperf.com` by default. To select a different trusted API, add `--runtime-endpoint ORIGIN` to **both** commands. Use HTTPS or loopback HTTP. For the SDK equivalent, run this alternative once after the same review. Running both versions consumes another six decisions if all checks execute.

```js
import {readFile} from 'node:fs/promises';
import {runNativeApi} from '@maxoperf/miniperf';

const yaml = await readFile('api.yaml', 'utf8');
const origin = 'https://app.maxoperf.com';
const result = await runNativeApi(yaml, 'k6', {
  signal: AbortSignal.timeout(60000),
  allowGenerated: true,
  freeRuntime: {origin, maxCalls: 6}
});
console.log(result.observed, result.runtime);
if (!result.ok) process.exitCode = 1;
```

## Reach a local application through a named tunnel

For a managed run, [register an active workspace tunnel](#register-workspace-tunnels). The following commands configure local execution.

Use `${tunnel.library}` wherever a journey needs the library origin. The [example](../examples/journey/tunnel.yaml) clicks Reserve and checks the result. Keep the fixture running in one terminal and try this from the checkout root in another.

```sh
export LIBRARY=http://127.0.0.1:41417
miniperf plan examples/journey/tunnel.yaml --explain
miniperf compile examples/journey/tunnel.yaml --live --tunnel library=LIBRARY
miniperf run examples/journey/tunnel.yaml --frozen --tunnel library=LIBRARY --json
```

Check for one completed iteration. Live compilation also clicks the button, so use disposable data. Planning lists required names without connecting. The selected profile and flows determine which names you need. Supply each once. Replace the environment value with an existing HTTPS tunnel origin to use a remote endpoint. Omit paths, credentials and query strings. Only loopback allows HTTP. You own the lifetime of an existing endpoint.

**Public exposure requires an explicit choice.** With `@maxoperf/tunnel` installed alongside MiniPerf, replacing `--tunnel library=LIBRARY` with `--expose library=41417` makes the whole local HTTP service publicly accessible through a temporary guest tunnel. Only use this for disposable services safe for public access. A guest warning page can interrupt browser automation. Use a configured authenticated tunnel for unattended browser runs. Managed assignments reject local port exposure.

For a token-backed session in Node, install both packages and supply a fresh handle per invocation. Keep the token outside the project.

```js
import tunnel from '@maxoperf/tunnel';
import {runJourney} from '@maxoperf/miniperf';

const token = process.env.LIBRARY_TUNNEL_TOKEN;
if (!token) throw Error('Set LIBRARY_TUNNEL_TOKEN');
const library = () => tunnel.runTunnelClient({
  host: '127.0.0.1', port: 41417, server: 'app.maxoperf.com:443',
  token, maxReconnects: 0
});
await runJourney('examples/journey/tunnel.yaml', {
  frozen: true, tunnels: {library}, signal: AbortSignal.timeout(60000),
  directory: 'library-results'
});
```

The SDK waits up to 20 seconds for each handle, then shares its origin across the invocation. It closes acquired handles on exit, including partial startup failure. If a session disconnects, execution stops. Check the target for partial writes before starting a new run. Review logs, traces and screenshots for resolved origins before sharing artifacts. Cloud operators must provide their own bindings. Uploading YAML does not forward a port.

## Reuse a target from a live compilation

Run the library fixture, then try either command. Both execute the journey and write its normal compilation lock. Each also prints suggestions for review. Neither edits your source YAML or creates a page map.

```sh
miniperf compile examples/journey/live.yaml --live --suggest-pages --json
node examples/journey/page-map.mjs
```

Look for the scenario and step path in each suggestion. Review its `page` object and save the approved values in `library.yaml` next to your project. You can edit names and add elements, such as the reservation status below.

```yaml
match:
  url: http://127.0.0.1:41417/record
  title: Library
elements:
  reserve-book: {role: button, name: Reserve book}
  status:
    locators:
      - {by: id, value: reservation-status}
      - {by: css, value: "output#status"}
```

Reference these elements from a new project in the same directory.

```yaml
pages:
  library: ./library.yaml
scenarios:
  reserve:
    browser: chrome
    steps:
      - go: http://127.0.0.1:41417/record
      - click: library.reserve-book
      - assertText: {target: library.status, expected: Reserved}
```

The explicit name chooses the locator. The `match` fields describe the observed page for review. They do not restrict navigation or select a map at runtime. Check the URL and title separately if your test requires those assertions.

The [SDK example](../examples/journey/page-map.mjs) opts in with `suggestPages: true`. Suggestions cover unique, eligible AI clicks on buttons and links by accessible name or a simple CSS ID. Manual steps, pinned actions, masked controls and bound tunnel origins are excluded. Numeric and ID-like path components become `*`. Query strings and fragments are dropped. Inspect the remaining host, path, title and labels for private data before sharing. Resolve conflicting suggestions by hand. The compiler never applies or uploads them automatically.

### Find an existing target before adding one

After saving the library map above, copy `examples/journey/live.yaml` to `review.yaml` next to `library.yaml`. Add this top-level binding to the copy and leave the AI instruction in place.

```yaml
pages:
  library: ./library.yaml
```

With the fixture still running, run `node examples/journey/page-map.mjs review.yaml` from the package root. The CLI equivalent is `miniperf compile review.yaml --live --suggest-pages --json`. Either command clicks the button. Inspect `suggestions[].matches` before editing the project.

| Match | What to review |
| --- | --- |
| `selector` | The suggested selector equals the stored one. Expect `library.reserve-book` here. Compare the returned stamp with the element in the plan after binding it. |
| `overlap` | An ordered locator list contains a matching ID, CSS ID or link text. Review earlier fallbacks before accepting. |
| `label` | The accessible role and name agree but the selector differs. Check the target manually. This hint has no stamp. |

Only the strongest matching group appears. Multiple candidates stay visible for review. With no matches the suggestion omits the field. To accept a match, [keep the instruction and bind the compiled action](#bind-an-ai-action-to-a-page-map) or replace the AI step with an explicit step such as `- click: library.reserve-book`. Compile again after editing.

Review uses the observed origin, path and title. Case-insensitive `*` patterns match inside one path segment or anywhere in the title. Escape a literal star with a backslash. An empty title pattern matches any title. Query strings and fragments are ignored. Map inspection uses local files, or only the available pins for a snapshot. Maps read solely for review do not become execution dependencies. The review does not search workspace revision history, choose among ties or change a stored map.

### Bind an AI action to a page map

Keep the original instruction, ID and runtime option when accepting a reviewed match. Declare the map under `pages` as shown in [named-twins.yaml](../examples/journey/named-twins.yaml), then reference an element of the [library page](../examples/journey/pages/library.yaml) inside `ai.compiled`.

```yaml
- id: reserve-book
  ai:
    action: act
    instruction: Click the Reserve book button
    compiled:
      - click: library.reserve-book
- id: check-reservation
  ai:
    action: assert
    instruction: Verify the status and the Reserve book button label
    compiled:
      - assertText: {target: library.status, expected: Reserved}
      - assertText: {target: library.reserve-book, expected: Reserve book}
```

With the library fixture running, try the example from the repository root.

```sh
miniperf plan examples/journey/named-twins.yaml --explain --json
miniperf compile examples/journey/named-twins.yaml --progress
miniperf run examples/journey/named-twins.yaml --frozen --json
```

Check `pageUses` for all three references to the two targets and compare the click stamp with the selector you reviewed. Expect two pinned decisions and one completed iteration with no model calls. If the stamp changes, inspect the new selector before running. [Pin the scenario](#pin-a-scenario-to-a-reviewed-flow-version) to keep the reviewed files available when upstream changes or disappears.

| Intent | Example inside `compiled` | To also support runtime mode |
| --- | --- | --- |
| Act | `- click: library.reserve-book` | Set `ai.action: act` |
| Read | `- storeText: library.status` or `- storeValue: form.name` | Set `ai.action: read` and `save` |
| Assert | `- assertText: {target: library.status, expected: Reserved}` | Set `ai.action: assert`. Use `assertValue` for an input. |
| Type | `- type: {target: form.name, value: Ada}` | Set `ai.action: type` and `ai.input: Ada` |

For deterministic replay alone, omit the action and input. Reads still require `save`. The form examples assume your project declares a form map with a name field. A map supplies the selector only. Keep values and assertions in the test. Even in runtime mode the compiler validates and tracks the inactive alternative. The evaluator receives the runtime instruction without the compiled selector. Changing the mode or a dependency requires a fresh compilation.

### Repair one named page element

Suppose a teammate fixed the Buy button and changed Cancel in the same page map. Your test needs the Buy fix now. Run [the SDK example](../examples/journey/repair.mjs) with `node examples/journey/repair.mjs` to try this in a temporary project. It needs no browser, provider or account.

For your own project, first [pin the scenario](#pin-a-scenario-to-a-reviewed-flow-version) while its locators still work. Use the names from your YAML in place of `buyer` and `cart.buy`. When the upstream map changes, inspect the affected steps and preview the proposed snapshot.

```sh
miniperf plan shop.yaml --scenario buyer --explain
miniperf project pin-flows shop.yaml --scenario buyer --element cart.buy --show-source
```

The plan lists expanded step paths, including nested flow calls. The preview reports the number of references, old and new locator hashes and a revision for approval. The optional `--show-source` prints the full old and proposed map locally. Verify that only the intended selector changed. To keep selector text out of logs, omit this option.

```sh
miniperf project pin-flows shop.yaml --scenario buyer --element cart.buy --apply --revision REVISION
miniperf compile shop.yaml --scenario buyer
miniperf run shop.yaml --scenario buyer --frozen
```

All explicit references to `cart.buy` in this scenario take the new locator. Other locators, match rules, manual selectors and other scenarios retain their reviewed values. You can delete the upstream files after applying the update. Keep the new snapshot directory with your project. To undo the change, [restore the previous snapshot](#restore-a-previous-snapshot).

Agents can read `pageUses` in `flow_resolve`. Pass the same `element` to `flow_compare` and `flow_pin` with the returned revision and client confirmation. The agent receives hashes and paths without the selector source. The SDK equivalents are `previewPageElement(file, scenario, element)` and `pinPageElement(file, scenario, element, revision)`.

Use a static named selector or an ordered list such as `buy: {locators: [{by: id, value: buy}, {by: css, value: ".buy"}]}`. References also resolve in a named single compiled action, each item in a compiled sequence, both drag endpoints and scroll targets. A repair replaces the ordered list as a unit. The list supports `id`, `name`, `css`, `xpath` and `linktext`. If the element is missing, unreferenced or shared under another binding, inspect the source and review the full dependency change. If the revision is stale, compare again. Never reuse an approval from a whole-file update.

### Keep a counter after a loop

Run the [counter example](../examples/journey/counter.yaml) once to see which branches ran. It needs no provider or browser.

```sh
miniperf run examples/journey/counter.yaml --frozen --progress --json --output counter-results
```

Expect one completed iteration with zero failures on stdout. The unselected assertion produces one `journeyOutcome` on stderr per pass. Look for `skipped` at `1.1.then.1`, `1.1.else.1` and `1.1.then.1`, in that order. Only the four assertions that ran contribute to step counts.

For built-in journeys, the SDK option `onJourneyOutcome` and the file `journey-outcomes.jsonl` in a fresh results directory carry the same events. MiniPerf creates that file only for runs with skips or interruptions. A `timed_out` read reached its deadline. An `uncertain` action may have taken effect, for example when a connection closes before the reply to a POST. Check the target before repeating it. Both failures retain `failed_error_code` in measured samples, with `TIMED_OUT` or `UNCERTAIN` in `sample.error.code` and the error file. See [how the engine records outcomes](journey-internals.md#journey-outcomes).

```yaml
# In counter.yaml, only the middle pass takes the then branch.
- repeat: 3
  counter: {name: n, start: 5, step: -2}
  steps:
    - if: '${n} === "3"'
      then:
        - assert: 'loop.number === 2'
      else:
        - assert: 'loop.number !== 2'
- assert: '${n} === "1"'
```

`repeat` gives the number of passes. The counter writes the strings `"5"`, `"3"` and `"1"` to a normal variable. The branch runs only on the second pass. Its value stays available after the loop. A zero count leaves the variable unchanged. Use `loop.index` or `loop.number` for temporary numeric positions. A counter requires a literal count, a safe integer start and a nonzero integer step that defaults to one. Avoid using the same name as a temporary index.

When exporting from MaxoPerf, the browser builder converts inclusive numeric ranges into a count and a counter. For example, start 5, end 0 and step −2 give three passes. The export accepts boolean constants, strict string comparisons such as `vars.n === "3"`, and combinations with `!`, `&&` and `||`. Script expressions that read the DOM or call functions require a separate conversion. Review the exported condition before execution. A missing variable stops the test.

### Walk the same CSV rows for each user

Keep [cities.csv](../examples/journey/cities.csv) alongside [cities.yaml](../examples/journey/cities.yaml). Run these commands from the repository root.

```sh
miniperf compile examples/journey/cities.yaml --json
miniperf run examples/journey/cities.yaml --frozen --json
```

Both users check Rome and Paris in order. Expect two completed iterations and zero failures. Use a project dataset instead when each user needs a different record.

```yaml
- forEach: {file: cities.csv, from: 2, to: 3}
  as: city
  steps:
    - assert: '${city.name} !== "Oslo"'
```

Rows start at one after the header. Both bounds are inclusive. Omit either bound to continue to that end of the file. Zero as a lower bound starts at the first row. Zero as an upper bound runs no steps. Inside the body, `loop.number` starts at one for the selection. Values stay strings, including leading zeroes.

The file reader assigns the row before checking the upper bound. After this example, `city.name` is Lima, the next record. When the file ends, the last record remains. A header alone leaves the variable unchanged. Array loops restore the previous alias.

Use a literal project-relative path to a UTF-8 comma-separated file with unique column names and matching row widths. Keep all loop files together under 16 MiB. Use synthetic data. Packing a project includes the full file, even rows outside the bounds. Recompile after changing the file. Agents can call `planJourney(file, {explain: true})` to check the selected rows' impact on AI decision counts without printing the rows.

### Visit each matching browser element

Start the [library server](../examples/journey/server.mjs) with `node examples/journey/server.mjs`. In a second terminal, run `miniperf run examples/journey/elements.yaml --frozen --json` from the repository root with Chrome installed. The [example](../examples/journey/elements.yaml) clicks both Reserve buttons in order and checks the edition after each click. Expect one completed iteration.

```yaml
- forEach:
    elements: [{role: button, name: Reserve}, {css: button}]
  as: edition
  steps:
    - storeText: {element: edition}
      save: caption
    - click: {element: edition}
```

MiniPerf waits up to the browser timeout for the first selector, then checks fallbacks in order without waiting. It visits all original matches from the first successful selector in document order. Zero matches skip the body. Add an explicit wait before the loop when at least one match is required.

Use `element: edition` to target the current node. To keep its text, save it to a variable before leaving the loop. A nested loop can reuse the same binding and the outer binding resumes afterward. Appended matches wait for a future loop. A click on a detached node fails, even if a new node matches the selector. Use `waitFor: {element: edition, condition: notpresent}` to check removal.

Agents should treat a null initial decision estimate for runtime AI inside this loop as unknown. The page determines the number of matches. The runtime decision limit still applies.

To share the selector, add `pages: {shop: shop.yaml}` at the project root and put `elements: {editions: {role: button, name: Reserve}}` in `shop.yaml`. Replace the selector list with `elements: shop.editions`. Inspect the reference with `plan --explain` and use the same flow snapshot commands as for a single click. To select a literal CSS tag and class when the tag is also a page name, use `elements: {css: shop.editions}`.

### Compile a loop against a live browser

Use a disposable target. Live compilation performs the requests and clicks in the selected path. Replaying a frozen lock performs them again. If a later assertion fails, inspect the target before retrying.

Start `node examples/journey/server.mjs` in one terminal. In a second terminal at the repository root, run the [two-copy example](../examples/journey/live-loop.yaml).

```sh
miniperf compile examples/journey/live-loop.yaml --live --progress
miniperf run examples/journey/live-loop.yaml --frozen --json
```

Each pass opens the library twice and reserves both copies. Look for one action with ID `reserve` in `live-loop.lock.yaml`. One completed iteration covers both copies. The compiler resolves the accessible name on the first visit and reuses the selector on the second visit. No inference provider is required here.

The SDK accepts `compileJourney(file, {live: true, signal})`. An agent can use `onProgress` to follow compilation decisions. Count visits separately from decisions. The driver evaluates conditions and iterates numbers, arrays, CSV rows and browser elements with the same scope rules as replay.

- A step must use the same action template on each visit. For different actions per row, use distinct source steps in an `if` block.
- Unvisited branches can use explicit actions, deterministic instructions or valid cached entries. If a new instruction requires a page the compiler never reaches, it preserves the prior lock. Supply a pinned action or test data that visits that branch.
- A partial live compile stops at the first visit to the selected leaf. If execution would leave the selected source range before reaching that leaf, compilation stops with an error.

### Compile through runtime AI steps

Use this when a visual decision opens the page you need for the next compiled action. The [mixed project](../examples/journey/mixed.yaml) displays two buttons with the same accessible name. The red one opens a library. The buttons swap sides on the second visit. Runtime AI chooses a button on each visit. The compiler resolves **Reserve book** once on the library page.

Start the [library server](../examples/journey/server.mjs) with `node examples/journey/server.mjs`. With Chrome installed, point these commands at a local vision model that accepts structured chat completions. Replace the model alias and port with your server settings.

```sh
miniperf compile examples/journey/mixed.yaml --live --evaluate-runtime \
  --runtime-provider local --runtime-model vision --runtime-endpoint http://127.0.0.1:8080/v1 \
  --progress --json
miniperf run examples/journey/mixed.yaml --frozen \
  --runtime-provider local --runtime-model vision --runtime-endpoint http://127.0.0.1:8080/v1 \
  --progress --json
```

**Both commands perform real browser actions.** Each pass needs two visual choices and can consume provider quota. Look for two successful `runtimeReceipt` events on compiler stderr and one `reserve` action in `mixed.lock.yaml`. The lock stores the compiled selector. The runtime choice stays in the source, so a frozen run still needs an evaluator.

- `--evaluate-runtime` authorizes the live compiler to send masked screenshots, element metadata and instructions to the evaluator. Review the page for sensitive content outside masked fields. This option is separate from `--share-page`, which shares eligible button and link names with a compiler.
- Use `--compile-provider` and `--runtime-provider` for separate models and credentials, or `--provider` to share one. The example uses native compilation and sends no compiler prompts. A configured free MaxoPerf development endpoint can replace the evaluator when the step needs no tools. Hosted availability remains pending.
- A missed branch consumes no runtime decisions. Repeated visits use fresh observations and share a 30-decision limit per pass. Review the page before retrying a failed pass. The previous lock remains intact, and external actions may already have taken effect.

### Match runtime decisions to YAML

Pass `--progress --json` to `run` or `compile --live --evaluate-runtime`. Read newline-delimited events from stderr and the final result from stdout. During replay, progress uses plain output so the terminal dashboard cannot overwrite the stream. Filter for events with a `runtimeReceipt` field. A provider can also report usage on stderr.

For a frozen archive, `project inspect FILE --frozen --json` lists `plan.executions[].runtimeSteps` on executions that use AI at runtime. Match each receipt to a listed `stepId` within the same revision. The catalog includes untaken branches. A loop can produce several invocation IDs for one step. The path uses zero-based indexes after shared flow expansion and before compiled instructions expand into individual browser actions. Replay receipts include the user ID, iteration and browser.

```ts
import {runJourney, type ReplayReceipt} from '@maxoperf/miniperf';

function record(receipt: ReplayReceipt) {
  const {stepId, invocationId, path, userId, iteration, reasonCode} = receipt;
  console.error(JSON.stringify({stepId, invocationId, path, userId, iteration, reasonCode}));
}
await runJourney(file, {directory, signal, runtimeProvider, frozen:true, onRuntimeReceipt:record});
```

Use the reviewed project and configured provider from your application. For offline analysis read the run's `.ai.ldjson` file from the results directory. It also contains author-supplied step labels. Treat these labels and scenario names as private project metadata.

Receipt durations don't overlap. `aiMs` is inference. Browser steps also report `toolMs` for tool calls, `driverMs` for screenshots, checks and scrolling, `actionMs` for the click, typing or read, and `appMs` for requested waits and the page settling after an action. HTTP assertions report `aiMs`, and their request latency stays in the samples.

Step and transaction response times leave out `aiMs`, `toolMs` and `driverMs`, so percentiles and pass/fail rules measure the application and the action. The receipts keep each of those durations. SDK `sample` callbacks also receive `wallMs`, the full elapsed time, for samples that had AI time removed. Saved KPI rows don't store `wallMs`. Direct `call` steps and hooks, including `beforeInference` and `afterInference`, still count toward response times.

Inference hooks don't count toward `aiMs` or the 20-second decision limit. A failing Inference hook ends the step with its own tool error, and the receipt reports `RUNTIME_AI_HOOK_FAILED` instead of a provider failure.

For an SDK integration, pass a visual provider explicitly. A receipt contains the scenario, expanded path, invocation ID, outcome, reason, decision count and timing. Keep the receipt separate from source files and logs of provider prompts.

```js
import {compileJourney, createJourneyProvider} from '@maxoperf/miniperf';

const signal = AbortSignal.timeout(90000);
const runtimeProvider = createJourneyProvider({
  provider: 'local', endpoint: 'http://127.0.0.1:8080/v1', model: 'vision', signal
});
await compileJourney('examples/journey/mixed.yaml', {
  live: true, evaluateRuntime: true, signal, runtimeProvider,
  onRuntimeReceipt: receipt => console.error(JSON.stringify(receipt))
});
```

## Compare and restore compiled actions

Suppose a new compilation of `browse` clicks the wrong button. You saved the earlier project with `project pack` as `known-good.json`. To switch back to its reviewed actions and compiler answers while keeping your current YAML, compare the two versions first.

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

If the instructions, earlier actions or dependencies no longer match, activation stops. Either recompile against your edits or use `project unpack` to restore the complete earlier project into a new directory. Use unpack for an incomplete backup or one without a lock, too. The [SDK example](../examples/journey/activate.mjs) accepts the same inputs in two calls.

```bash
node examples/journey/activate.mjs miniperf.yaml known-good.json browse
node examples/journey/activate.mjs miniperf.yaml known-good.json browse REVIEWED_HASH before-switch.json
```

See [agent approval](assistants.md#review-a-compilation-with-an-agent) and [how activation checks the lock](journey-internals.md#verify-a-compilation-before-activation).

## Wait for the right page state

A button can be ready to click while the application is still saving a change. After a successful interaction, MiniPerf checks for pending fetch and XHR requests in the active frame. This applies to live compilation, frozen playback and runtime AI clicks and typing. The wait adds to the elapsed action time. It does not create an extra step or repeat the interaction.

A request can finish before the application updates the page. When you know the signal that distinguishes the new state, name it explicitly. Here the checkout page shows an indicator while it updates the total.

```yaml
scenarios:
  cart:
    steps:
      - go: https://shop.example/cart
      - ai: "Click CSS #update"
      - ai: "Wait for #spinner to disappear"
      - ai: "Wait for .total to be visible within 3500ms"
      - ai: "Click CSS #checkout"
```

Quote instructions containing a space followed by `#` so YAML keeps the selector. For example, write `- ai: "Click CSS #update"`. Simple ID and class waits compile locally. They default to 30 seconds. Use `to be present` or `to be removed` for DOM membership, and `to be clickable` for action readiness. A disappearance check can pass before an indicator first appears. Prefer a positive signal unique to the new state when available.

An automatic wait ends after five seconds at most. A runtime action may have less time left. Two capped waits disable automatic request waiting for the rest of that browser session. Look for `MINIPERF_SETTLE_CAPPED` on long-polling pages. Explicit waits and assertions still run. Background workers, WebSockets and delayed timers can change the application after the automatic check.

## Call a named workspace flow

Put `Read with identity.yaml` in the project's `flows` directory as shown in the example and reference its name in [the scenario](../examples/journey/named.yaml).

```yaml
scenarios:
  browse:
    steps:
      - ai: Use Read with identity with TITLE="New, with notes", PASSWORD=secret:READER
```

The first `with` belongs to the name. The next one introduces the arguments. Quote a value containing a comma with double quotes. Keep `secret:READER` unquoted so MiniPerf binds it at execution. The parameter `PASSWORD` must accept a secret. Use `var:NAME` to refer to a variable instead. The flow expands before compilation and this example requires no model.

Start `node examples/journey/server.mjs` in another terminal. Use only a dummy value with the local demo. Compile and preview the package before supplying that value.

```bash
miniperf compile examples/journey/named.yaml
miniperf project pack examples/journey/named.yaml --json
READER=demo-reader miniperf run examples/journey/named.yaml --frozen --output named-results
```

The manifest lists `READER`. Bind it separately in every workspace. For multiline calls or special characters, use the explicit `use` and `with` mapping with a named reference such as `PASSWORD: ${secret.READER}`.

## Return API values from nested flows

Use [the catalog scenario](../examples/journey/outputs.yaml) when more than one caller needs the same lookup. The [inner flow](../examples/journey/flows/catalog-entry.yaml) reads the book ID from the JSON body and the media type from a response header. The [outer flow](../examples/journey/flows/find-book.yaml) uses the ID and returns both values under its own names. Each caller chooses the names to keep.

```yaml
- use: ./flows/find-book.yaml
  save: {book: selected, media: responseType}
- request:
    url: ${config.origin}/books/${selected}
    headers:
      X-Catalog-Format: ${responseType}
    status: 200
```

Start `node examples/journey/server.mjs` in one terminal. From the checkout root in another terminal, run the commands below.

```sh
miniperf compile examples/journey/outputs.yaml
miniperf run examples/journey/outputs.yaml --frozen --json
```

Expect one completed iteration with three successful requests. The final request goes to `/books/17` with `X-Catalog-Format: application/json`. Stop the fixture with Ctrl+C. Both `extract` and `extract-jsonpath` support output names. Avoid assigning the same destination to two outputs, including an output that keeps its original name.

## Configure an offline YAML editor

Run `miniperf lsp` as your editor's language server for diagnostics, completion, go to definition, references and rename. `miniperf check` reports the same problems in a terminal or CI job. See [editor support and authoring commands](editor.md). The schema comment below also works with a general YAML language server.

Run this once from your project directory with the installed MiniPerf CLI. Commit the result alongside your journey so editors and agents can validate the same version without network access.

```sh
miniperf project schema > journey.schema.json
```

Put this comment at the top of a project next to the schema. Editors that use the YAML language server will offer completions and flag structural mistakes as you type.

```yaml
# yaml-language-server: $schema=./journey.schema.json
version: 1
scenarios:
  stock:
    steps:
      - request: { url: 'http://127.0.0.1:8080/stock' }
```

For a local npm installation you can point the comment directly at `./node_modules/@maxoperf/miniperf/schemas/journey-v1.schema.json`. If you copied the schema, regenerate it and review the diff when upgrading MiniPerf.

For HTTP journeys, project and scenario `headers` each accept a mapping or a single reference such as `headers: "${config.defaultHeaders}"`. The reference must resolve to a mapping. Scenario headers override matching project headers regardless of case. If your editor flags the reference, refresh the project schema to 1.17.0 or later. Keep `version: 1` in your YAML.

To check the same document from a Node.js script, install `yaml` alongside MiniPerf and save this as `validate.mjs`. Run `node validate.mjs stock.yaml`.

```js
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { inferVersion, validate } from '@maxoperf/miniperf/schemas';

const project = parse(readFileSync(process.argv[2], 'utf8'));
const id = 'journey-project';
const errors = validate(id, inferVersion(id, project), project);
for (const error of errors) console.error(error);
if (errors.length) process.exitCode = 1;
```

Try deleting `url` or putting `click` and `request` on the same step. Both fail before any traffic. The schema covers native project structure, including nested steps, tool sources, browser options and hooks. Separate flow files and legacy load configurations use different formats. Follow up with `miniperf plan stock.yaml --explain` to resolve project dependencies. A structural check cannot tell you whether the target is reachable, credentials work or a browser can find an element.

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

## Monitors

A top-level `monitors` mapping polls signal sources while the journey runs and fails it with exit 3 on their criteria. It takes the source lists, `criteria`, `replay` and `include` described in the "Check a queue from a journey" section of `site/guides/monitoring.md` in the MiniPerf repository. The SDK `runJourney` options `monitorPermissions`, `monitorSources` and `onMonitorWarning` correspond to the CLI grant and messages. Native script exports do not carry monitors.

### Managed supervisor contract

- Resolve a selected workspace integration and saved query to `monitors` source rows before launch, after checking workspace access. Rows name credentials only through `token-env`, `query-key-env` and `api-key-env`. Put the values in the environment of worker 0 alone, never in the project.
- Start every worker with the same project. Only partition 0 polls. Pass `--allow-monitor KIND` for each approved kind to that worker.
- Treat exit 3 from any worker as a failed verdict. A `stop` check ends only worker 0, so cancel the rest of the run. A lost worker 0 is not replaced: fail the run.
- Collect `monitor-results.json`, `monitor-*.csv` and, with `replay: true`, `monitor-replay.json` from worker 0.
- Plan collector load: 20 signals at a 20 ms interval (1,000 polls a second) used about a fifth of one core in the guarded benchmark, with no dropped polls. The test `test/monitor-distributed.test.mjs` fails above half a core. Slow signals poll at their own interval, and a slow source drops polls instead of queueing them.
