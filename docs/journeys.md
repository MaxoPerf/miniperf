# MiniPerf guides

Start with [one local API check](../site/guides/first-api.md). After you see one completed iteration with zero failures, choose the task you want to tackle.

## Check a file before running it

`miniperf check` reports a misspelled key, a wrong `request` field and a profile that sets more than config values, with line and column, also inside flows. `run` and `ci` stop on an unknown key too; only a managed run of a stored project goes on and warns. See [key checks](https://miniperf.io/library/ref-journey.html#key-checks-before-traffic) and [why did my run fail](result-diagnosis.md#why-did-my-run-fail).

To load test a URL, run `miniperf run https://demo.maxoperf.com --users 10 --duration 30s`. It saves a journey under `.miniperf/quick/` that you can edit. The file keeps the query of the URL, readable only by you. Use `${secret.NAME}` for a token before you share it. `--users` and `--duration` also replace the load of a file with one execution row.

## Choose a learning path

| Path | Start here | Continue with |
| --- | --- | --- |
| API | [Read a book](../site/guides/first-api.md) | [Reuse its ID](../site/guides/api-data.md), [correlate responses](../site/guides/correlation.md) or [connect other services](../site/guides/protocols.md) |
| Load | [Measure a baseline](../site/guides/performance.md) | [Adjust the rate](../site/guides/pace-users.md), [monitor the target](../site/guides/monitoring.md) and [diagnose a failure](../site/guides/results.md) |
| Browser | [Replay the reservation](#run-a-native-journey) | [Record a visit](../site/guides/record-browser.md) and [repair a selector](../site/guides/page-map.md) |
| AI | [Choose when to compile](../site/guides/compilation.md) | [Check a model](../site/guides/choose-provider.md) and [freeze actions for replay](../site/guides/frozen-replay.md) |
| Existing scripts | [Choose an executor](../site/guides/controls.md) | [Convert a test](converters.md) or [import saved results](../site/guides/import-results.md) |
| Agents | [Connect an assistant](../site/guides/mcp.md) | [Review editor changes](../site/guides/agent-edits.md) or [add a project tool](../site/guides/project-tools.md) |

Use [Journey YAML](https://miniperf.io/library/ref-journey.html) for actions in a scenario's `steps`. Use [Workload YAML](https://miniperf.io/library/ref-workload.html) to run existing scripts through an executor. Check [CI output](terminal.md#piped-and-ci-output), [extend MiniPerf](../site/guides/extending.md) or [review a MaxoPerf transfer](maxoperf.md) when you're ready.

## Run a native journey

Use Node.js 22.12 or later and Google Chrome. The [library project](../examples/api/journey/miniperf.yaml) exercises one HTTP request, a reusable flow, a local function and a browser session. Its one English step needs an AI provider the first time you compile it. Set one with `miniperf ai use`. Read [sentences that work](sentences.md) and [how AI reads your page and acts](../site/guides/compilation.md#how-ai-reads-your-page-and-acts), including what is sent.

Install once with npm. The same package includes the SDK.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
```

For one command, use `npx @maxoperf/miniperf plan miniperf.yaml`. For JavaScript imports install `@maxoperf/miniperf` locally. 

The examples below use paths relative to the repository root unless a section specifies another directory. Start the library fixture in one terminal.

```sh
node examples/api/journey/server.mjs
```

Open another terminal at the repository root. Read [the local tool](../examples/api/journey/catalog.mjs) before allowing it to run with `--trust-tools`.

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
miniperf plan examples/api/journey/miniperf.yaml
miniperf compile examples/api/journey/miniperf.yaml
miniperf run examples/api/journey/miniperf.yaml --frozen --trust-tools --json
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

## Run a project by filename

The CLI recognizes a local YAML or JSON file with a top-level `version: 1` and `steps` in a named scenario. Put the file first, followed by any run options. These two forms use the same runner. Choose one to avoid sending traffic twice.

```sh
miniperf miniperf.yaml --frozen --json
miniperf run miniperf.yaml --frozen --json
```

Use the explicit `run` command for unversioned journeys. A numeric `steps` in a workload's execution settings still describes load pacing. Existing workload files support composition, aliases and `-o` overrides. Supply one native project at a time and use its profiles, variables and flow files. Mixing a versioned journey into a workload configuration fails before execution.

Local runs read `MINIPERF_FROZEN=1` to require `--frozen`. A flag on the command line overrides the variable. For AI settings see [Set your AI provider once](#set-your-ai-provider-once).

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

1. The loader expanded [lookup.yaml](../examples/api/journey/lookup.yaml) inside the Reserve transaction. The request extracts the first book ID into the current user's iteration.
2. The [catalog function](../examples/api/journey/catalog.mjs) receives that ID and the configured origin. Its return value becomes the variable `url`. Only enable `--trust-tools` for projects whose executable tools, MCP servers and browser settings you trust. Local modules run with the privileges of the CLI process.
3. The browser opened the returned address. The fixture requires an X-Reader header on both the API and browser requests. Browser overrides apply to the first navigated origin.
4. The compiler translated `"Click CSS #reserve"` into a click in `miniperf.lock.yaml`. Quote instructions with a space before a hash sign so YAML preserves the selector.
5. The final assertion checked the live DOM. Change the expected text and recompile to observe a failure. Running a changed AI journey against its old lock with `--frozen` rejects the stale plan.

## Choose browsers for a run

The [library browser project](../examples/api/journey/browsers.yaml) selects Firefox at the project level and a 720 × 800 viewport in the scenario. The scenario inherits Firefox. Use `browser.name` to switch one scenario to another browser or `browsers: [chromium, firefox]` on a scenario to run both. A command-line selection overrides the list for that run.

From the repository root, check the selected browsers before starting the fixture.

<!-- file: examples/api/journey/browsers.yaml -->
```yaml
# Set a Firefox viewport for a reservation
# The project selects Firefox. The library scenario supplies a 720 by 800 viewport,
# opens /record and clicks #reserve. The assertion tries the status ID before the
# output selector.
version: 1
browser: firefox
scenarios:
  library:
    browser:
      viewport: {width: 720, height: 800}
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
```

```sh
miniperf plan examples/api/journey/browsers.yaml --json
miniperf doctor examples/api/journey/browsers.yaml --browsers chromium,firefox
```

If either executable is missing, install the matching Playwright builds with the command that `doctor` prints, for example `npx playwright-core@1.59.1 install chromium firefox`. Keep the version: another Playwright release downloads browser revisions that this build does not start. Playwright verifies these downloads itself and honors `HTTPS_PROXY`, `PLAYWRIGHT_DOWNLOAD_HOST` and `PLAYWRIGHT_BROWSERS_PATH`. On Linux, `npx playwright-core@1.59.1 install-deps webkit` installs system libraries and needs root. On a distribution that this Playwright release does not list, such as Ubuntu 26.04, set `PLAYWRIGHT_HOST_PLATFORM_OVERRIDE=ubuntu24.04-x64` for both the install and the run.

Start `node examples/api/journey/server.mjs` in a separate terminal and run the same project twice.

```sh
miniperf run examples/api/journey/browsers.yaml --json
miniperf run examples/api/journey/browsers.yaml --browsers chromium,firefox --json
```

Expect one completed iteration in the first run and two in the second. Each browser gets the configured number of users. Stop the fixture with Ctrl+C.

## Write sentences and let compile link the responses

Use disposable data. Compilation can send real GET and POST probes and share URLs and response excerpts with an AI provider. Saved recordings retain full URLs and redact only selected JSON fields. Review the [recording precautions and offline plan](../site/guides/correlation.md#write-sentences-and-let-compile-link-the-responses)

## Package a TypeScript hook and step

The SDK scaffold exports two named functions alongside its default executor plugin. The [SDK example](../examples/api/journey/sdk-hooks.yaml) calls `measured.bookKey` in a loop hook, saves its return value and calls `measured.checkBook` in the body. The second function checks that the key belongs to the current user and book.

From a project with matching builds of the CLI and SDK installed, create the example package in a new directory. Inspect `measured-plugin/src/index.ts` before installing the tarball.

```sh
miniperf sdk scaffold measured-plugin --typescript
(cd measured-plugin && npm install && npm pack)
npm install ./measured-plugin/measured-plugin-0.1.0.tgz
cp node_modules/@maxoperf/miniperf/examples/api/journey/sdk-hooks.yaml books.yaml
miniperf compile books.yaml
miniperf run books.yaml --frozen --trust-tools --json
```

Expect one completed iteration with both assertions passing. Replacing the installed entry file or package manifest invalidates the lock. Keep your package manager lock and review the whole installed dependency tree. An older import-only package may need a default export condition pointing to the same compiled ESM file so the compiler can resolve its entry.

Use `JourneyTool<Input, Output>` for editor feedback. The host passes arguments as the first parameter and `JourneyToolContext` as the second. Validate values at runtime, check `signal` before effects and narrow optional fields for each caller. A run hook can execute outside any virtual user. The SDK supplies types and does not sandbox local code.

## Replace parts of the HTTP engine

List a project file or installed package under `plugins`, then name a part as `{plugin: "id:name", with: {...}}` in `execution[].scheduler`, `transport`, `requestHooks`, a `plugin` step, `datasets`, `extract`, `assert` or `outputs`. The contracts are in preview, run locally only and need `--trust-tools` for project files and for packages that the journey names. Follow [Engine plugins](../site/guides/engine-plugins.md).

## Transaction budgets

See [the runnable Books budget](https://miniperf.io/library/ref-journey.html#check-a-latency-budget-after-warm-up). Write each rule as text. `hits!=5` checks an exact count. An empty label selection counts as zero for this check. A failed criterion returns exit 3. An individual request can still end the run with exit 1.

## Monitors

A top-level `monitors` mapping polls signal sources while the journey runs and fails it with exit 3 on their criteria. It takes the source lists, `criteria`, `replay` and `include` described in [Check a queue from a journey](../site/guides/monitoring.md#check-a-queue-from-a-journey). The SDK `runJourney` options `monitorPermissions`, `monitorSources` and `onMonitorWarning` correspond to the CLI grant and messages. Native script exports do not carry monitors.

### Managed supervisor contract

- Resolve a selected workspace integration and saved query to `monitors` source rows before launch, after checking workspace access. Rows name credentials only through `token-env`, `query-key-env` and `api-key-env`. Put the values in the environment of worker 0 alone, never in the project.
- Start every worker with the same project. Only partition 0 polls. Pass `--allow-monitor KIND` for each approved kind to that worker.
- Treat exit 3 from any worker as a failed verdict. A `stop` check ends only worker 0, so cancel the rest of the run. A lost worker 0 is not replaced: fail the run.
- Collect `monitor-results.json`, `monitor-*.csv` and, with `replay: true`, `monitor-replay.json` from worker 0.
- Plan collector load: 20 signals at a 20 ms interval (1,000 polls a second) used about a fifth of one core in the guarded benchmark, with no dropped polls. The test `test/monitor-distributed.test.mjs` fails above half a core. Slow signals poll at their own interval, and a slow source drops polls instead of queueing them.

## More topics

Each topic lives on one guide.

- **Turn instructions into a journey:** <a id="instructions-that-mention-sensitive-fields"></a>[Instructions that mention sensitive fields](../site/guides/draft-instructions.md#instructions-that-mention-sensitive-fields), <a id="import-indented-ai-instructions"></a>[Import indented AI instructions](../site/guides/draft-instructions.md#import-indented-ai-instructions), <a id="write-the-input"></a>[Write the input](../site/guides/draft-instructions.md#write-the-input), <a id="compile-a-javascript-block"></a>[Compile a JavaScript block](../site/guides/draft-instructions.md#compile-a-javascript-block), <a id="fixed-pauses"></a>[Fixed pauses](../site/guides/draft-instructions.md#fixed-pauses), <a id="map-source-lines-in-an-editor"></a>[Map source lines in an editor](../site/guides/draft-instructions.md#map-source-lines-in-an-editor), <a id="import-structured-editor-rows"></a>[Import structured editor rows](../site/guides/draft-instructions.md#import-structured-editor-rows).
- **Control a timed journey:** <a id="pause-one-scenario-locally"></a>[Pause one scenario locally](../site/guides/pace-users.md#pause-one-scenario-locally), <a id="schedule-local-load"></a>[Schedule local load](../site/guides/pace-users.md#schedule-local-load), <a id="resize-a-timed-journey"></a>[Resize a timed journey](../site/guides/pace-users.md#resize-a-timed-journey).
- **Review a live compilation:** <a id="agent-workflow"></a>[Agent workflow](../site/guides/compile-review.md#agent-workflow), <a id="diagnose-and-compile-incrementally"></a>[Diagnose and compile incrementally](../site/guides/compile-review.md#diagnose-and-compile-incrementally), <a id="check-a-model-before-sharing-a-project"></a>[Check a model before sharing a project](../site/guides/compile-review.md#check-a-model-before-sharing-a-project), <a id="estimate-requests-and-cost"></a>[Estimate requests and cost](../site/guides/compile-review.md#estimate-requests-and-cost), <a id="evaluate-a-screenshot-with-cursor-or-agy"></a>[Evaluate a screenshot with Cursor or agy](../site/guides/compile-review.md#evaluate-a-screenshot-with-cursor-or-agy), <a id="select-a-step-to-compile"></a>[Select a step to compile](../site/guides/compile-review.md#select-a-step-to-compile), <a id="compile-against-a-live-browser"></a>[Compile against a live browser](../site/guides/compile-review.md#compile-against-a-live-browser), <a id="require-evidence-for-a-visual-check"></a>[Require evidence for a visual check](../site/guides/compile-review.md#require-evidence-for-a-visual-check), <a id="answer-an-ambiguous-click-during-live-compilation"></a>[Answer an ambiguous click during live compilation](../site/guides/compile-review.md#answer-an-ambiguous-click-during-live-compilation), <a id="connect-an-agent"></a>[Connect an agent](../site/guides/compile-review.md#connect-an-agent).
- **Record a browser visit:** <a id="start-from-a-browser"></a>[Start from a browser](../site/guides/record-browser.md#start-from-a-browser).
- **Bring a tool into a project:** <a id="use-the-node-api"></a>[Use the Node API](../site/guides/project-tools.md#use-the-node-api), <a id="extend-the-test"></a>[Extend the test](../site/guides/project-tools.md#extend-the-test), <a id="add-a-code-library"></a>[Add a code library](../site/guides/project-tools.md#add-a-code-library), <a id="import-selected-mcp-methods"></a>[Import selected MCP methods](../site/guides/project-tools.md#import-selected-mcp-methods), <a id="inspect-project-tools"></a>[Inspect project tools](../site/guides/project-tools.md#inspect-project-tools), <a id="try-or-add-one-tool"></a>[Try or add one tool](../site/guides/project-tools.md#try-or-add-one-tool), <a id="bind-an-mcp-server-through-a-tunnel"></a>[Bind an MCP server through a tunnel](../site/guides/project-tools.md#bind-an-mcp-server-through-a-tunnel), <a id="read-an-mcp-resource"></a>[Read an MCP resource](../site/guides/project-tools.md#read-an-mcp-resource), <a id="check-an-mcp-server-version"></a>[Check an MCP server version](../site/guides/project-tools.md#check-an-mcp-server-version), <a id="tool-calls-failures-and-receipts"></a>[Tool calls, failures and receipts](../site/guides/project-tools.md#tool-calls-failures-and-receipts), <a id="compile-a-tool-call-for-replay"></a>[Compile a tool call for replay](../site/guides/project-tools.md#compile-a-tool-call-for-replay), <a id="let-ai-consult-a-tool"></a>[Let AI consult a tool](../site/guides/project-tools.md#let-ai-consult-a-tool), <a id="ask-a-local-model-for-exactly-one-click"></a>[Ask a local model for exactly one click](../site/guides/project-tools.md#ask-a-local-model-for-exactly-one-click).
- **Coordinate a queue across workers:** <a id="share-a-queue-across-two-local-workers"></a>[Share a queue across two local workers](../site/guides/coordinate-workers.md#share-a-queue-across-two-local-workers), <a id="share-state-across-hosts-with-mutual-tls"></a>[Share state across hosts with mutual TLS](../site/guides/coordinate-workers.md#share-state-across-hosts-with-mutual-tls), <a id="start-the-coordinator"></a>[Start the coordinator](../site/guides/coordinate-workers.md#start-the-coordinator), <a id="connect-each-worker"></a>[Connect each worker](../site/guides/coordinate-workers.md#connect-each-worker), <a id="launch-a-cli-worker"></a>[Launch a CLI worker](../site/guides/coordinate-workers.md#launch-a-cli-worker), <a id="keep-tls-credentials-in-the-supervisor"></a>[Keep TLS credentials in the supervisor](../site/guides/coordinate-workers.md#keep-tls-credentials-in-the-supervisor), <a id="recheck-worker-access-during-a-run"></a>[Recheck worker access during a run](../site/guides/coordinate-workers.md#recheck-worker-access-during-a-run).
- **Review changes from an editor agent:** <a id="connect-an-editor-agent"></a>[Connect an editor agent](../site/guides/agent-edits.md#connect-an-editor-agent), <a id="keep-edits-reviewable"></a>[Keep edits reviewable](../site/guides/agent-edits.md#keep-edits-reviewable), <a id="change-a-named-flow-without-losing-comments"></a>[Change a named flow without losing comments](../site/guides/agent-edits.md#change-a-named-flow-without-losing-comments), <a id="configure-an-offline-yaml-editor"></a>[Configure an offline YAML editor](../site/guides/agent-edits.md#configure-an-offline-yaml-editor).
- **Replay a reviewed set of actions:** <a id="understand-a-frozen-run"></a>[Understand a frozen run](../site/guides/frozen-replay.md#understand-a-frozen-run), <a id="keep-a-reviewed-action-when-switching-to-runtime-ai"></a>[Keep a reviewed action when switching to Runtime AI](../site/guides/frozen-replay.md#keep-a-reviewed-action-when-switching-to-runtime-ai), <a id="compile-a-guest-checkout"></a>[Compile a guest checkout](../site/guides/frozen-replay.md#compile-a-guest-checkout), <a id="compile-an-instruction-on-every-run"></a>[Compile an instruction on every run](../site/guides/frozen-replay.md#compile-an-instruction-on-every-run), <a id="replay-a-reviewed-form-without-a-provider"></a>[Replay a reviewed form without a provider](../site/guides/frozen-replay.md#replay-a-reviewed-form-without-a-provider), <a id="save-a-frozen-copy"></a>[Save a frozen copy](../site/guides/frozen-replay.md#save-a-frozen-copy), <a id="review-a-scheduled-mcp-call"></a>[Review a scheduled MCP call](../site/guides/frozen-replay.md#review-a-scheduled-mcp-call), <a id="switch-a-reviewed-step-to-runtime"></a>[Switch a reviewed step to runtime](../site/guides/frozen-replay.md#switch-a-reviewed-step-to-runtime), <a id="generate-repeated-assertions-with-a-provider"></a>[Generate repeated assertions with a provider](../site/guides/frozen-replay.md#generate-repeated-assertions-with-a-provider), <a id="compare-and-restore-compiled-actions"></a>[Compare and restore compiled actions](../site/guides/frozen-replay.md#compare-and-restore-compiled-actions), <a id="check-generated-locks-and-bundles"></a>[Check generated locks and bundles](../site/guides/frozen-replay.md#check-generated-locks-and-bundles).
- **Pass a result between services:** <a id="call-websocket-and-grpc-services"></a>[Call WebSocket and gRPC services](../site/guides/protocols.md#call-websocket-and-grpc-services), <a id="retry-a-busy-http-endpoint"></a>[Retry a busy HTTP endpoint](../site/guides/protocols.md#retry-a-busy-http-endpoint), <a id="measure-http-header-latency"></a>[Measure HTTP header latency](../site/guides/protocols.md#measure-http-header-latency).
- **Assign data to virtual users:** <a id="keep-values-between-visits"></a>[Keep values between visits](../site/guides/user-data.md#keep-values-between-visits), <a id="assign-data-to-users-and-visits"></a>[Assign data to users and visits](../site/guides/user-data.md#assign-data-to-users-and-visits), <a id="read-response-keys-containing-dots-or-spaces"></a>[Read response keys containing dots or spaces](../site/guides/user-data.md#read-response-keys-containing-dots-or-spaces), <a id="give-each-native-api-user-its-own-data"></a>[Give each native API user its own data](../site/guides/user-data.md#give-each-native-api-user-its-own-data).
- **Reuse a login across API and browser steps:** <a id="carry-a-login-between-api-and-browser-steps"></a>[Carry a login between API and browser steps](../site/guides/login-session.md#carry-a-login-between-api-and-browser-steps), <a id="sign-an-http-request"></a>[Sign an HTTP request](../site/guides/login-session.md#sign-an-http-request), <a id="send-headers-to-selected-addresses"></a>[Send headers to selected addresses](../site/guides/login-session.md#send-headers-to-selected-addresses).
- **Run a browser matrix and inspect a session:** <a id="split-users-across-browsers"></a>[Split users across browsers](../site/guides/browser-sessions.md#split-users-across-browsers), <a id="manage-browser-sessions-from-node"></a>[Manage browser sessions from Node](../site/guides/browser-sessions.md#manage-browser-sessions-from-node), <a id="capture-a-browser-session"></a>[Capture a browser session](../site/guides/browser-sessions.md#capture-a-browser-session), <a id="run-reviewed-page-scripts"></a>[Run reviewed page scripts](../site/guides/browser-sessions.md#run-reviewed-page-scripts).
- **Compile one API test for four load engines:** <a id="verify-request-headers-and-bodies-on-loopback"></a>[Verify request headers and bodies on loopback](../site/guides/native-api.md#verify-request-headers-and-bodies-on-loopback), <a id="compile-a-shared-api-flow-with-scoped-guidance"></a>[Compile a shared API flow with scoped guidance](../site/guides/native-api.md#compile-a-shared-api-flow-with-scoped-guidance).
- **Turn an API response into a decision:** <a id="let-runtime-ai-follow-an-api-response"></a>[Let runtime AI follow an API response](../site/guides/http-decisions.md#let-runtime-ai-follow-an-api-response), <a id="compile-http-steps-into-ordered-requests"></a>[Compile HTTP steps into ordered requests](../site/guides/http-decisions.md#compile-http-steps-into-ordered-requests), <a id="pin-the-engine-version"></a>[Pin the engine version](../site/guides/http-decisions.md#pin-the-engine-version), <a id="pin-a-native-http-driver"></a>[Pin a native HTTP driver](../site/guides/http-decisions.md#pin-a-native-http-driver).
- **Extract and protect response values:** <a id="extract-with-a-regex-xpath-css-selector-or-cookie"></a>[Extract with a regex, XPath, CSS selector or cookie](../site/guides/extract-values.md#extract-with-a-regex-xpath-css-selector-or-cookie), <a id="keep-extracted-credentials-private"></a>[Keep extracted credentials private](../site/guides/extract-values.md#keep-extracted-credentials-private), <a id="preserve-repeated-query-parameters"></a>[Preserve repeated query parameters](../site/guides/extract-values.md#preserve-repeated-query-parameters), <a id="branch-repeat-upload-and-clean-up-in-a-native-http-plan"></a>[Branch, repeat, upload and clean up in a native HTTP plan](../site/guides/extract-values.md#branch-repeat-upload-and-clean-up-in-a-native-http-plan).
- **Follow a changing ID across API calls:** <a id="correlate-a-string-inside-a-json-array"></a>[Correlate a string inside a JSON array](../site/guides/correlation.md#correlate-a-string-inside-a-json-array), <a id="reuse-a-public-response-header-and-a-json-value"></a>[Reuse a public response header and a JSON value](../site/guides/correlation.md#reuse-a-public-response-header-and-a-json-value), <a id="reuse-a-redirect-parameter-without-following-the-redirect"></a>[Reuse a redirect parameter without following the redirect](../site/guides/correlation.md#reuse-a-redirect-parameter-without-following-the-redirect), <a id="read-form-and-plain-text-response-fields"></a>[Read form and plain text response fields](../site/guides/correlation.md#reuse-form-and-plain-text-response-fields).
- **Run a hook before each request:** <a id="add-a-hook-to-every-http-request"></a>[Add a hook to every HTTP request](../site/guides/request-hooks.md#add-a-hook-to-every-http-request), <a id="prepare-each-loop-item"></a>[Prepare each loop item](../site/guides/request-hooks.md#prepare-each-loop-item).
- **Exchange a project with MaxoPerf:** <a id="move-a-project-between-local-workspaces"></a>[Move a project between local workspaces](../site/guides/exchange.md#move-a-project-between-local-workspaces), <a id="prepare-a-report-without-sending-test-traffic"></a>[Prepare a report without sending test traffic](../site/guides/exchange.md#prepare-a-report-without-sending-test-traffic), <a id="exchange-projects-with-maxoperf"></a>[Exchange projects with MaxoPerf](../site/guides/exchange.md#exchange-projects-with-maxoperf), <a id="pin-a-local-run-to-a-project-revision"></a>[Pin a local run to a project revision](../site/guides/exchange.md#pin-a-local-run-to-a-project-revision), <a id="upload-local-results"></a>[Upload local results](../site/guides/exchange.md#upload-local-results), <a id="compile-an-uploaded-source-into-a-separate-copy"></a>[Compile an uploaded source into a separate copy](../site/guides/exchange.md#compile-an-uploaded-source-into-a-separate-copy), <a id="review-and-compile-with-the-node-sdk"></a>[Review and compile with the Node SDK](../site/guides/exchange.md#review-and-compile-with-the-node-sdk), <a id="reproduce-a-run-after-the-project-changes"></a>[Reproduce a run after the project changes](../site/guides/exchange.md#reproduce-a-run-after-the-project-changes), <a id="move-a-git-project-between-workspaces"></a>[Move a Git project between workspaces](../site/guides/exchange.md#move-a-git-project-between-workspaces), <a id="make-an-older-revision-current-again"></a>[Make an older revision current again](../site/guides/exchange.md#make-an-older-revision-current-again).
- **Pack a request list with its data:** <a id="package-generated-k6-requests"></a>[Package generated k6 requests](../site/guides/pack-requests.md#package-generated-k6-requests), <a id="use-csv-query-values-with-k6"></a>[Use CSV query values with k6](../site/guides/pack-requests.md#use-csv-query-values-with-k6), <a id="group-requests-in-portable-load-tests"></a>[Group requests in portable load tests](../site/guides/pack-requests.md#group-requests-in-portable-load-tests), <a id="share-an-origin-across-requests"></a>[Share an origin across requests](../site/guides/pack-requests.md#share-an-origin-across-requests), <a id="set-headers-for-a-request-list"></a>[Set headers for a request list](../site/guides/pack-requests.md#set-headers-for-a-request-list), <a id="run-locally-and-preview-two-workers"></a>[Run locally and preview two workers](../site/guides/pack-requests.md#run-locally-and-preview-two-workers), <a id="package-csv-inputs-for-k6-and-jmeter"></a>[Package CSV inputs for k6 and JMeter](../site/guides/pack-requests.md#package-csv-inputs-for-k6-and-jmeter), <a id="choose-the-csv-declaration"></a>[Choose the CSV declaration](../site/guides/pack-requests.md#choose-the-csv-declaration), <a id="review-file-paths-and-worker-behavior"></a>[Review file paths and worker behavior](../site/guides/pack-requests.md#review-file-paths-and-worker-behavior), <a id="let-a-k6-script-own-its-load"></a>[Let a k6 script own its load](../site/guides/pack-requests.md#let-a-k6-script-own-its-load), <a id="package-a-timed-native-k6-script"></a>[Package a timed native k6 script](../site/guides/pack-requests.md#package-a-timed-native-k6-script), <a id="package-a-jmeter-terminal-session"></a>[Package a JMeter terminal session](../site/guides/pack-requests.md#package-a-jmeter-terminal-session), <a id="time-a-portable-http-request-list"></a>[Time a portable HTTP request list](../site/guides/pack-requests.md#time-a-portable-http-request-list), <a id="package-generated-gatling-requests"></a>[Package generated Gatling requests](../site/guides/pack-requests.md#package-generated-gatling-requests), <a id="package-a-generated-locust-request-list"></a>[Package a generated Locust request list](../site/guides/pack-requests.md#package-a-generated-locust-request-list), <a id="choose-portable-locust-settings"></a>[Choose portable Locust settings](../site/guides/pack-requests.md#choose-portable-locust-settings), <a id="use-csv-query-values-with-locust"></a>[Use CSV query values with Locust](../site/guides/pack-requests.md#use-csv-query-values-with-locust).
- **Check how a package divides work:** <a id="package-jmeter-requests-and-k6-together"></a>[Package JMeter requests and k6 together](../site/guides/plan-workers.md#package-jmeter-requests-and-k6-together), <a id="preview-a-distributed-load-before-launch"></a>[Preview a distributed load before launch](../site/guides/plan-workers.md#preview-a-distributed-load-before-launch), <a id="preview-weighted-worker-groups"></a>[Preview weighted worker groups](../site/guides/plan-workers.md#preview-weighted-worker-groups), <a id="check-a-packed-run-before-allocating-workers"></a>[Check a packed run before allocating workers](../site/guides/plan-workers.md#check-a-packed-run-before-allocating-workers).
- **Launch a reviewed revision:** <a id="register-and-launch-a-managed-revision"></a>[Register and launch a managed revision](../site/guides/launch.md#register-and-launch-a-managed-revision), <a id="register-load-across-aws-regions"></a>[Register load across AWS regions](../site/guides/launch.md#register-load-across-aws-regions), <a id="recover-a-lost-review-file"></a>[Recover a lost review file](../site/guides/launch.md#recover-a-lost-review-file), <a id="check-a-launch-without-starting-work"></a>[Check a launch without starting work](../site/guides/launch.md#check-a-launch-without-starting-work), <a id="cancel-a-managed-run"></a>[Cancel a managed run](../site/guides/launch.md#cancel-a-managed-run), <a id="register-and-launch-from-typescript"></a>[Register and launch from TypeScript](../site/guides/launch.md#register-and-launch-from-typescript), <a id="review-public-values-and-runtime-ai-together-in-typescript"></a>[Review public values and runtime AI together in TypeScript](../site/guides/launch.md#review-public-values-and-runtime-ai-together-in-typescript), <a id="share-projects-from-an-editor-agent"></a>[Share projects from an editor agent](../site/guides/launch.md#share-projects-from-an-editor-agent), <a id="launch-a-reviewed-test-from-mcp"></a>[Launch a reviewed test from MCP](../site/guides/launch.md#launch-a-reviewed-test-from-mcp).
- **Bind a managed journey to its environment:** <a id="register-public-environment-values"></a>[Register public environment values](../site/guides/bind-project.md#register-public-environment-values), <a id="validate-the-map"></a>[Validate the map](../site/guides/bind-project.md#validate-the-map), <a id="register-the-same-values-with-the-sdk"></a>[Register the same values with the SDK](../site/guides/bind-project.md#register-the-same-values-with-the-sdk), <a id="store-local-secrets"></a>[Store local secrets](../site/guides/bind-project.md#store-local-secrets), <a id="register-workspace-secrets"></a>[Register workspace secrets](../site/guides/bind-project.md#register-workspace-secrets), <a id="use-a-token-on-one-request"></a>[Use a token on one request](../site/guides/bind-project.md#use-a-token-on-one-request), <a id="register-workspace-secrets-with-the-sdk"></a>[Register workspace secrets with the SDK](../site/guides/bind-project.md#register-workspace-secrets-with-the-sdk), <a id="approve-fixed-mcp-resource-reads"></a>[Approve fixed MCP resource reads](../site/guides/bind-project.md#approve-fixed-mcp-resource-reads), <a id="register-workspace-tunnels"></a>[Register workspace tunnels](../site/guides/bind-project.md#register-workspace-tunnels), <a id="use-the-same-alias-locally-and-in-maxoperf"></a>[Use the same alias locally and in MaxoPerf](../site/guides/bind-project.md#use-the-same-alias-locally-and-in-maxoperf), <a id="register-a-tunnel-with-the-sdk"></a>[Register a tunnel with the SDK](../site/guides/bind-project.md#register-a-tunnel-with-the-sdk), <a id="send-a-token-to-a-local-mcp-server"></a>[Send a token to a local MCP server](../site/guides/bind-project.md#send-a-token-to-a-local-mcp-server), <a id="reach-a-local-application-through-a-named-tunnel"></a>[Reach a local application through a named tunnel](../site/guides/bind-project.md#reach-a-local-application-through-a-named-tunnel).
- **Approve managed AI checks:** <a id="approve-managed-runtime-ai"></a>[Approve managed runtime AI](../site/guides/approve-runtime.md#approve-managed-runtime-ai), <a id="try-a-mixed-reservation-journey-locally"></a>[Try a mixed reservation journey locally](../site/guides/approve-runtime.md#try-a-mixed-reservation-journey-locally), <a id="review-a-tunnel-and-runtime-ai-together"></a>[Review a tunnel and runtime AI together](../site/guides/approve-runtime.md#review-a-tunnel-and-runtime-ai-together), <a id="combine-a-public-site-with-an-ai-assertion"></a>[Combine a public site with an AI assertion](../site/guides/approve-runtime.md#combine-a-public-site-with-an-ai-assertion).
- **Pin and restore a shared flow:** <a id="trace-shared-instructions-and-ai-mode"></a>[Trace shared instructions and AI mode](../site/guides/pinned-flows.md#trace-shared-instructions-and-ai-mode), <a id="pin-a-scenario-to-a-reviewed-flow-version"></a>[Pin a scenario to a reviewed flow version](../site/guides/pinned-flows.md#pin-a-scenario-to-a-reviewed-flow-version), <a id="review-and-apply-a-change"></a>[Review and apply a change](../site/guides/pinned-flows.md#review-and-apply-a-change), <a id="migrate-a-snapshot-that-used-local-child-paths"></a>[Migrate a snapshot that used local child paths](../site/guides/pinned-flows.md#migrate-a-snapshot-that-used-local-child-paths), <a id="update-a-single-pinned-file"></a>[Update a single pinned file](../site/guides/pinned-flows.md#update-a-single-pinned-file), <a id="share-and-edit-a-page-map"></a>[Share and edit a page map](../site/guides/pinned-flows.md#share-and-edit-a-page-map), <a id="restore-a-previous-snapshot"></a>[Restore a previous snapshot](../site/guides/pinned-flows.md#restore-a-previous-snapshot), <a id="fetch-flows-from-git-packages-or-a-workspace"></a>[Fetch flows from Git, packages or a workspace](../site/guides/pinned-flows.md#fetch-flows-from-git-packages-or-a-workspace), <a id="suggest-flow-calls-and-detach-them"></a>[Suggest flow calls and detach them](../site/guides/pinned-flows.md#suggest-flow-calls-and-detach-them), <a id="call-a-named-workspace-flow"></a>[Call a named workspace flow](../site/guides/pinned-flows.md#call-a-named-workspace-flow), <a id="return-api-values-from-nested-flows"></a>[Return API values from nested flows](../site/guides/pinned-flows.md#return-api-values-from-nested-flows).
- **Configure separate models for compilation and replay:** <a id="set-your-ai-provider-once"></a>[Set your AI provider once](../site/guides/choose-provider.md#set-your-ai-provider-once), <a id="choose-separate-models-for-compilation-and-runtime"></a>[Choose separate models for compilation and runtime](../site/guides/choose-provider.md#choose-separate-models-for-compilation-and-runtime), <a id="estimate-runtime-ai-usage-offline"></a>[Estimate runtime AI usage offline](../site/guides/choose-provider.md#estimate-runtime-ai-usage-offline), <a id="evaluate-http-responses-in-a-journey"></a>[Evaluate HTTP responses in a journey](../site/guides/choose-provider.md#evaluate-http-responses-in-a-journey), <a id="use-maxoperf-runtime-ai-without-an-account"></a>[Use MaxoPerf runtime AI without an account](../site/guides/choose-provider.md#use-maxoperf-runtime-ai-without-an-account), <a id="check-http-responses-with-the-same-free-allowance"></a>[Check HTTP responses with the same free allowance](../site/guides/choose-provider.md#check-http-responses-with-the-same-free-allowance).
- **Reuse and repair a page element:** <a id="reuse-a-target-from-a-live-compilation"></a>[Reuse a target from a live compilation](../site/guides/page-map.md#reuse-a-target-from-a-live-compilation), <a id="find-an-existing-target-before-adding-one"></a>[Find an existing target before adding one](../site/guides/page-map.md#find-an-existing-target-before-adding-one), <a id="bind-an-ai-action-to-a-page-map"></a>[Bind an AI action to a page map](../site/guides/page-map.md#bind-an-ai-action-to-a-page-map), <a id="repair-one-named-page-element"></a>[Repair one named page element](../site/guides/page-map.md#repair-one-named-page-element), <a id="wait-for-the-right-page-state"></a>[Wait for the right page state](../site/guides/page-map.md#wait-for-the-right-page-state).
- **Repeat steps over rows and elements:** <a id="keep-a-counter-after-a-loop"></a>[Keep a counter after a loop](../site/guides/loop-items.md#keep-a-counter-after-a-loop), <a id="walk-the-same-csv-rows-for-each-user"></a>[Walk the same CSV rows for each user](../site/guides/loop-items.md#walk-the-same-csv-rows-for-each-user), <a id="visit-each-matching-browser-element"></a>[Visit each matching browser element](../site/guides/loop-items.md#visit-each-matching-browser-element), <a id="compile-a-loop-against-a-live-browser"></a>[Compile a loop against a live browser](../site/guides/loop-items.md#compile-a-loop-against-a-live-browser), <a id="compile-through-runtime-ai-steps"></a>[Compile through runtime AI steps](../site/guides/loop-items.md#compile-through-runtime-ai-steps), <a id="match-runtime-decisions-to-yaml"></a>[Match runtime decisions to YAML](../site/guides/loop-items.md#match-runtime-decisions-to-yaml).
