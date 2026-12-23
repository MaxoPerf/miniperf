# MiniPerf guides

Start with [one local API check](../site/guides/first-api.md). After you see one completed iteration with zero failures, choose the task you want to tackle.

## Check a file before running it

`miniperf check` reports a misspelled key, a wrong `request` field and a profile that sets more than config values, with line and column, also inside flows. `run` and `ci` stop on an unknown key too; only a managed run of a stored project goes on and warns. See [key checks](https://miniperf.io/library/ref-journey.html#key-checks-before-traffic) and [why did my run fail](result-diagnosis.md#why-did-my-run-fail).

To load test a URL, run `miniperf run http://localhost:3000 --users 10 --duration 30s`. It saves a journey under `.miniperf/quick/` that you can edit. `--users` and `--duration` also replace the load of a file with one execution row.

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

Use Node.js 22.12 or later and Google Chrome. The [library project](../examples/api/journey/miniperf.yaml) exercises one HTTP request, a reusable flow, a local function and a browser session. Its one English step needs an AI provider the first time you compile it. Set one with `miniperf ai use`.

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

## Instructions that mention sensitive fields

[Turn instructions into a journey](../site/guides/draft-instructions.md#instructions-that-mention-sensitive-fields)

## Import indented AI instructions

[Turn instructions into a journey](../site/guides/draft-instructions.md#import-indented-ai-instructions)

### Write the input

[Turn instructions into a journey](../site/guides/draft-instructions.md#write-the-input)

### Compile a JavaScript block

[Turn instructions into a journey](../site/guides/draft-instructions.md#compile-a-javascript-block)

### Fixed pauses

[Turn instructions into a journey](../site/guides/draft-instructions.md#fixed-pauses)

### Map source lines in an editor

[Turn instructions into a journey](../site/guides/draft-instructions.md#map-source-lines-in-an-editor)

### Import structured editor rows

[Turn instructions into a journey](../site/guides/draft-instructions.md#import-structured-editor-rows)

## Run a project by filename

The CLI recognizes a local YAML or JSON file with a top-level `version: 1` and `steps` in a named scenario. Put the file first, followed by any run options. These two forms use the same runner. Choose one to avoid sending traffic twice.

```sh
miniperf miniperf.yaml --frozen --json
miniperf run miniperf.yaml --frozen --json
```

Use the explicit `run` command for unversioned journeys. A numeric `steps` in a workload's execution settings still describes load pacing. Existing workload files support composition, aliases and `-o` overrides. Supply one native project at a time and use its profiles, variables and flow files. Mixing a versioned journey into a workload configuration fails before execution.

Local runs read `MINIPERF_FROZEN=1` to require `--frozen`. A flag on the command line overrides the variable. For AI settings see [Set your AI provider once](#set-your-ai-provider-once).

## Pause one scenario locally

[Control a timed journey](../site/guides/pace-users.md#pause-one-scenario-locally)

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

## Agent workflow

[Review a live compilation](../site/guides/compile-review.md#agent-workflow)

## Start from a browser

[Record a browser visit](../site/guides/record-browser.md#start-from-a-browser)

## Diagnose and compile incrementally

[Review a live compilation](../site/guides/compile-review.md#diagnose-and-compile-incrementally)

### Check a model before sharing a project

[Review a live compilation](../site/guides/compile-review.md#check-a-model-before-sharing-a-project)

### Estimate requests and cost

[Review a live compilation](../site/guides/compile-review.md#estimate-requests-and-cost)

### Evaluate a screenshot with Cursor or agy

[Review a live compilation](../site/guides/compile-review.md#evaluate-a-screenshot-with-cursor-or-agy)

### Select a step to compile

[Review a live compilation](../site/guides/compile-review.md#select-a-step-to-compile)

## Compile against a live browser

[Review a live compilation](../site/guides/compile-review.md#compile-against-a-live-browser)

## Use the Node API

[Bring a tool into a project](../site/guides/project-tools.md#use-the-node-api)

## Extend the test

[Bring a tool into a project](../site/guides/project-tools.md#extend-the-test)

## Share a queue across two local workers

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#share-a-queue-across-two-local-workers)

## Share state across hosts with mutual TLS

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#share-state-across-hosts-with-mutual-tls)

### Start the coordinator

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#start-the-coordinator)

### Connect each worker

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#connect-each-worker)

### Launch a CLI worker

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#launch-a-cli-worker)

### Keep TLS credentials in the supervisor

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#keep-tls-credentials-in-the-supervisor)

## Recheck worker access during a run

[Coordinate a queue across workers](../site/guides/coordinate-workers.md#recheck-worker-access-during-a-run)

## Connect an editor agent

[Review changes from an editor agent](../site/guides/agent-edits.md#connect-an-editor-agent)

## Keep edits reviewable

[Review changes from an editor agent](../site/guides/agent-edits.md#keep-edits-reviewable)

### Change a named flow without losing comments

[Review changes from an editor agent](../site/guides/agent-edits.md#change-a-named-flow-without-losing-comments)

## Understand a frozen run

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#understand-a-frozen-run)

## Add a code library

[Bring a tool into a project](../site/guides/project-tools.md#add-a-code-library)

## Import selected MCP methods

[Bring a tool into a project](../site/guides/project-tools.md#import-selected-mcp-methods)

## Inspect project tools

[Bring a tool into a project](../site/guides/project-tools.md#inspect-project-tools)

## Try or add one tool

[Bring a tool into a project](../site/guides/project-tools.md#try-or-add-one-tool)

## Bind an MCP server through a tunnel

[Bring a tool into a project](../site/guides/project-tools.md#bind-an-mcp-server-through-a-tunnel)

## Read an MCP resource

[Bring a tool into a project](../site/guides/project-tools.md#read-an-mcp-resource)

## Check an MCP server version

[Bring a tool into a project](../site/guides/project-tools.md#check-an-mcp-server-version)

## Tool calls, failures and receipts

[Bring a tool into a project](../site/guides/project-tools.md#tool-calls-failures-and-receipts)

## Compile a tool call for replay

[Bring a tool into a project](../site/guides/project-tools.md#compile-a-tool-call-for-replay)

## Require evidence for a visual check

[Review a live compilation](../site/guides/compile-review.md#require-evidence-for-a-visual-check)

## Let AI consult a tool

[Bring a tool into a project](../site/guides/project-tools.md#let-ai-consult-a-tool)

### Ask a local model for exactly one click

[Bring a tool into a project](../site/guides/project-tools.md#ask-a-local-model-for-exactly-one-click)

## Call WebSocket and gRPC services

[Pass a result between services](../site/guides/protocols.md#call-websocket-and-grpc-services)

## Schedule local load

[Control a timed journey](../site/guides/pace-users.md#schedule-local-load)

### Resize a timed journey

[Control a timed journey](../site/guides/pace-users.md#resize-a-timed-journey)

## Keep values between visits

[Assign data to virtual users](../site/guides/user-data.md#keep-values-between-visits)

## Assign data to users and visits

[Assign data to virtual users](../site/guides/user-data.md#assign-data-to-users-and-visits)

## Read response keys containing dots or spaces

[Assign data to virtual users](../site/guides/user-data.md#read-response-keys-containing-dots-or-spaces)

## Carry a login between API and browser steps

[Reuse a login across API and browser steps](../site/guides/login-session.md#carry-a-login-between-api-and-browser-steps)

## Sign an HTTP request

[Reuse a login across API and browser steps](../site/guides/login-session.md#sign-an-http-request)

## Send headers to selected addresses

[Reuse a login across API and browser steps](../site/guides/login-session.md#send-headers-to-selected-addresses)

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

## Split users across browsers

[Run a browser matrix and inspect a session](../site/guides/browser-sessions.md#split-users-across-browsers)

## Manage browser sessions from Node

[Run a browser matrix and inspect a session](../site/guides/browser-sessions.md#manage-browser-sessions-from-node)

## Capture a browser session

[Run a browser matrix and inspect a session](../site/guides/browser-sessions.md#capture-a-browser-session)

## Run reviewed page scripts

[Run a browser matrix and inspect a session](../site/guides/browser-sessions.md#run-reviewed-page-scripts)

## Verify request headers and bodies on loopback

[Compile one API test for four load engines](../site/guides/native-api.md#verify-request-headers-and-bodies-on-loopback)

## Let runtime AI follow an API response

[Turn an API response into a decision](../site/guides/http-decisions.md#let-runtime-ai-follow-an-api-response)

## Compile HTTP steps into ordered requests

[Turn an API response into a decision](../site/guides/http-decisions.md#compile-http-steps-into-ordered-requests)

## Compile a shared API flow with scoped guidance

[Compile one API test for four load engines](../site/guides/native-api.md#compile-a-shared-api-flow-with-scoped-guidance)

## Extract with a regex, XPath, CSS selector or cookie

[Extract and protect response values](../site/guides/extract-values.md#extract-with-a-regex-xpath-css-selector-or-cookie)

### Keep extracted credentials private

[Extract and protect response values](../site/guides/extract-values.md#keep-extracted-credentials-private)

## Pin the engine version

[Turn an API response into a decision](../site/guides/http-decisions.md#pin-the-engine-version)

## Give each native API user its own data

[Assign data to virtual users](../site/guides/user-data.md#give-each-native-api-user-its-own-data)

## Write sentences and let compile link the responses

Use disposable data. Compilation can send real GET and POST probes and share URLs and response excerpts with an AI provider. Saved recordings retain full URLs and redact only selected JSON fields. Review the [recording precautions and offline plan](../site/guides/correlation.md#write-sentences-and-let-compile-link-the-responses)

## Correlate a string inside a JSON array

[Follow a changing ID across API calls](../site/guides/correlation.md#correlate-a-string-inside-a-json-array)

## Reuse a public response header and a JSON value

[Follow a changing ID across API calls](../site/guides/correlation.md#reuse-a-public-response-header-and-a-json-value)

## Reuse a redirect parameter without following the redirect

[Follow a changing ID across API calls](../site/guides/correlation.md#reuse-a-redirect-parameter-without-following-the-redirect)

## Read form and plain text response fields

[Follow a changing ID across API calls](../site/guides/correlation.md#reuse-form-and-plain-text-response-fields)

## Preserve repeated query parameters

[Extract and protect response values](../site/guides/extract-values.md#preserve-repeated-query-parameters)

### Branch, repeat, upload and clean up in a native HTTP plan

[Extract and protect response values](../site/guides/extract-values.md#branch-repeat-upload-and-clean-up-in-a-native-http-plan)

## Retry a busy HTTP endpoint

[Pass a result between services](../site/guides/protocols.md#retry-a-busy-http-endpoint)

### Measure HTTP header latency

[Pass a result between services](../site/guides/protocols.md#measure-http-header-latency)

## Add a hook to every HTTP request

[Run a hook before each request](../site/guides/request-hooks.md#add-a-hook-to-every-http-request)

## Prepare each loop item

[Run a hook before each request](../site/guides/request-hooks.md#prepare-each-loop-item)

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

## Move a project between local workspaces

[Exchange a project with MaxoPerf](../site/guides/exchange.md#move-a-project-between-local-workspaces)

## Package generated k6 requests

[Pack a request list with its data](../site/guides/pack-requests.md#package-generated-k6-requests)

### Use CSV query values with k6

[Pack a request list with its data](../site/guides/pack-requests.md#use-csv-query-values-with-k6)

### Group requests in portable load tests

[Pack a request list with its data](../site/guides/pack-requests.md#group-requests-in-portable-load-tests)

### Share an origin across requests

[Pack a request list with its data](../site/guides/pack-requests.md#share-an-origin-across-requests)

### Set headers for a request list

[Pack a request list with its data](../site/guides/pack-requests.md#set-headers-for-a-request-list)

### Run locally and preview two workers

[Pack a request list with its data](../site/guides/pack-requests.md#run-locally-and-preview-two-workers)

## Package CSV inputs for k6 and JMeter

[Pack a request list with its data](../site/guides/pack-requests.md#package-csv-inputs-for-k6-and-jmeter)

### Choose the CSV declaration

[Pack a request list with its data](../site/guides/pack-requests.md#choose-the-csv-declaration)

### Review file paths and worker behavior

[Pack a request list with its data](../site/guides/pack-requests.md#review-file-paths-and-worker-behavior)

### Let a k6 script own its load

[Pack a request list with its data](../site/guides/pack-requests.md#let-a-k6-script-own-its-load)

## Package a timed native k6 script

[Pack a request list with its data](../site/guides/pack-requests.md#package-a-timed-native-k6-script)

## Package a JMeter terminal session

[Pack a request list with its data](../site/guides/pack-requests.md#package-a-jmeter-terminal-session)

## Package JMeter requests and k6 together

[Check how a package divides work](../site/guides/plan-workers.md#package-jmeter-requests-and-k6-together)

### Preview a distributed load before launch

[Check how a package divides work](../site/guides/plan-workers.md#preview-a-distributed-load-before-launch)

### Preview weighted worker groups

[Check how a package divides work](../site/guides/plan-workers.md#preview-weighted-worker-groups)

## Time a portable HTTP request list

[Pack a request list with its data](../site/guides/pack-requests.md#time-a-portable-http-request-list)

## Package generated Gatling requests

[Pack a request list with its data](../site/guides/pack-requests.md#package-generated-gatling-requests)

## Package a generated Locust request list

[Pack a request list with its data](../site/guides/pack-requests.md#package-a-generated-locust-request-list)

### Choose portable Locust settings

[Pack a request list with its data](../site/guides/pack-requests.md#choose-portable-locust-settings)

### Use CSV query values with Locust

[Pack a request list with its data](../site/guides/pack-requests.md#use-csv-query-values-with-locust)

## Pin a native HTTP driver

[Turn an API response into a decision](../site/guides/http-decisions.md#pin-a-native-http-driver)

## Prepare a report without sending test traffic

[Exchange a project with MaxoPerf](../site/guides/exchange.md#prepare-a-report-without-sending-test-traffic)

## Check a packed run before allocating workers

[Check how a package divides work](../site/guides/plan-workers.md#check-a-packed-run-before-allocating-workers)

## Exchange projects with MaxoPerf

[Exchange a project with MaxoPerf](../site/guides/exchange.md#exchange-projects-with-maxoperf)

### Pin a local run to a project revision

[Exchange a project with MaxoPerf](../site/guides/exchange.md#pin-a-local-run-to-a-project-revision)

### Upload local results

[Exchange a project with MaxoPerf](../site/guides/exchange.md#upload-local-results)

### Compile an uploaded source into a separate copy

[Exchange a project with MaxoPerf](../site/guides/exchange.md#compile-an-uploaded-source-into-a-separate-copy)

#### Review and compile with the Node SDK

[Exchange a project with MaxoPerf](../site/guides/exchange.md#review-and-compile-with-the-node-sdk)

### Register and launch a managed revision

[Launch a reviewed revision](../site/guides/launch.md#register-and-launch-a-managed-revision)

### Register load across AWS regions

[Launch a reviewed revision](../site/guides/launch.md#register-load-across-aws-regions)

### Register public environment values

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-public-environment-values)

#### Validate the map

[Bind a managed journey to its environment](../site/guides/bind-project.md#validate-the-map)

#### Register the same values with the SDK

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-the-same-values-with-the-sdk)

### Store local secrets

[Bind a managed journey to its environment](../site/guides/bind-project.md#store-local-secrets)

### Register workspace secrets

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-workspace-secrets)

#### Use a token on one request

[Bind a managed journey to its environment](../site/guides/bind-project.md#use-a-token-on-one-request)

#### Register workspace secrets with the SDK

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-workspace-secrets-with-the-sdk)

### Approve fixed MCP resource reads

[Bind a managed journey to its environment](../site/guides/bind-project.md#approve-fixed-mcp-resource-reads)

### Register workspace tunnels

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-workspace-tunnels)

#### Use the same alias locally and in MaxoPerf

[Bind a managed journey to its environment](../site/guides/bind-project.md#use-the-same-alias-locally-and-in-maxoperf)

#### Register a tunnel with the SDK

[Bind a managed journey to its environment](../site/guides/bind-project.md#register-a-tunnel-with-the-sdk)

### Send a token to a local MCP server

[Bind a managed journey to its environment](../site/guides/bind-project.md#send-a-token-to-a-local-mcp-server)

### Recover a lost review file

[Launch a reviewed revision](../site/guides/launch.md#recover-a-lost-review-file)

### Check a launch without starting work

[Launch a reviewed revision](../site/guides/launch.md#check-a-launch-without-starting-work)

### Cancel a managed run

[Launch a reviewed revision](../site/guides/launch.md#cancel-a-managed-run)

### Approve managed runtime AI

[Approve managed AI checks](../site/guides/approve-runtime.md#approve-managed-runtime-ai)

#### Try a mixed reservation journey locally

[Approve managed AI checks](../site/guides/approve-runtime.md#try-a-mixed-reservation-journey-locally)

#### Review a tunnel and runtime AI together

[Approve managed AI checks](../site/guides/approve-runtime.md#review-a-tunnel-and-runtime-ai-together)

#### Combine a public site with an AI assertion

[Approve managed AI checks](../site/guides/approve-runtime.md#combine-a-public-site-with-an-ai-assertion)

### Register and launch from TypeScript

[Launch a reviewed revision](../site/guides/launch.md#register-and-launch-from-typescript)

#### Review public values and runtime AI together in TypeScript

[Launch a reviewed revision](../site/guides/launch.md#review-public-values-and-runtime-ai-together-in-typescript)

### Share projects from an editor agent

[Launch a reviewed revision](../site/guides/launch.md#share-projects-from-an-editor-agent)

### Launch a reviewed test from MCP

[Launch a reviewed revision](../site/guides/launch.md#launch-a-reviewed-test-from-mcp)

### Reproduce a run after the project changes

[Exchange a project with MaxoPerf](../site/guides/exchange.md#reproduce-a-run-after-the-project-changes)

### Move a Git project between workspaces

[Exchange a project with MaxoPerf](../site/guides/exchange.md#move-a-git-project-between-workspaces)

### Make an older revision current again

[Exchange a project with MaxoPerf](../site/guides/exchange.md#make-an-older-revision-current-again)

## Trace shared instructions and AI mode

[Pin and restore a shared flow](../site/guides/pinned-flows.md#trace-shared-instructions-and-ai-mode)

## Pin a scenario to a reviewed flow version

[Pin and restore a shared flow](../site/guides/pinned-flows.md#pin-a-scenario-to-a-reviewed-flow-version)

### Review and apply a change

[Pin and restore a shared flow](../site/guides/pinned-flows.md#review-and-apply-a-change)

### Migrate a snapshot that used local child paths

[Pin and restore a shared flow](../site/guides/pinned-flows.md#migrate-a-snapshot-that-used-local-child-paths)

### Update a single pinned file

[Pin and restore a shared flow](../site/guides/pinned-flows.md#update-a-single-pinned-file)

### Share and edit a page map

[Pin and restore a shared flow](../site/guides/pinned-flows.md#share-and-edit-a-page-map)

### Restore a previous snapshot

[Pin and restore a shared flow](../site/guides/pinned-flows.md#restore-a-previous-snapshot)

## Fetch flows from Git, packages or a workspace

[Pin and restore a shared flow](../site/guides/pinned-flows.md#fetch-flows-from-git-packages-or-a-workspace)

## Suggest flow calls and detach them

[Pin and restore a shared flow](../site/guides/pinned-flows.md#suggest-flow-calls-and-detach-them)

## Keep a reviewed action when switching to Runtime AI

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#keep-a-reviewed-action-when-switching-to-runtime-ai)

## Compile a guest checkout

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#compile-a-guest-checkout)

### Compile an instruction on every run

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#compile-an-instruction-on-every-run)

### Replay a reviewed form without a provider

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#replay-a-reviewed-form-without-a-provider)

### Save a frozen copy

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#save-a-frozen-copy)

#### Review a scheduled MCP call

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#review-a-scheduled-mcp-call)

### Switch a reviewed step to runtime

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#switch-a-reviewed-step-to-runtime)

### Generate repeated assertions with a provider

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#generate-repeated-assertions-with-a-provider)

## Answer an ambiguous click during live compilation

[Review a live compilation](../site/guides/compile-review.md#answer-an-ambiguous-click-during-live-compilation)

### Connect an agent

[Review a live compilation](../site/guides/compile-review.md#connect-an-agent)

## Set your AI provider once

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#set-your-ai-provider-once)

## Choose separate models for compilation and runtime

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#choose-separate-models-for-compilation-and-runtime)

## Estimate runtime AI usage offline

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#estimate-runtime-ai-usage-offline)

## Evaluate HTTP responses in a journey

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#evaluate-http-responses-in-a-journey)

## Use MaxoPerf runtime AI without an account

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#use-maxoperf-runtime-ai-without-an-account)

### Check HTTP responses with the same free allowance

[Configure separate models for compilation and replay](../site/guides/choose-provider.md#check-http-responses-with-the-same-free-allowance)

## Reach a local application through a named tunnel

[Bind a managed journey to its environment](../site/guides/bind-project.md#reach-a-local-application-through-a-named-tunnel)

## Reuse a target from a live compilation

[Reuse and repair a page element](../site/guides/page-map.md#reuse-a-target-from-a-live-compilation)

### Find an existing target before adding one

[Reuse and repair a page element](../site/guides/page-map.md#find-an-existing-target-before-adding-one)

### Bind an AI action to a page map

[Reuse and repair a page element](../site/guides/page-map.md#bind-an-ai-action-to-a-page-map)

### Repair one named page element

[Reuse and repair a page element](../site/guides/page-map.md#repair-one-named-page-element)

### Keep a counter after a loop

[Repeat steps over rows and elements](../site/guides/loop-items.md#keep-a-counter-after-a-loop)

### Walk the same CSV rows for each user

[Repeat steps over rows and elements](../site/guides/loop-items.md#walk-the-same-csv-rows-for-each-user)

### Visit each matching browser element

[Repeat steps over rows and elements](../site/guides/loop-items.md#visit-each-matching-browser-element)

### Compile a loop against a live browser

[Repeat steps over rows and elements](../site/guides/loop-items.md#compile-a-loop-against-a-live-browser)

### Compile through runtime AI steps

[Repeat steps over rows and elements](../site/guides/loop-items.md#compile-through-runtime-ai-steps)

### Match runtime decisions to YAML

[Repeat steps over rows and elements](../site/guides/loop-items.md#match-runtime-decisions-to-yaml)

## Compare and restore compiled actions

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#compare-and-restore-compiled-actions)

## Wait for the right page state

[Reuse and repair a page element](../site/guides/page-map.md#wait-for-the-right-page-state)

## Call a named workspace flow

[Pin and restore a shared flow](../site/guides/pinned-flows.md#call-a-named-workspace-flow)

## Return API values from nested flows

[Pin and restore a shared flow](../site/guides/pinned-flows.md#return-api-values-from-nested-flows)

## Configure an offline YAML editor

[Review changes from an editor agent](../site/guides/agent-edits.md#configure-an-offline-yaml-editor)

## Check generated locks and bundles

[Replay a reviewed set of actions](../site/guides/frozen-replay.md#check-generated-locks-and-bundles)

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
