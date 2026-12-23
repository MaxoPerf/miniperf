# Extending MiniPerf
<!-- navigation {"group":"extending","destination":"Guides","short":"Extending MiniPerf"} -->

Use a Journey tool to call your code from a step or hook. Use an SDK plugin to change how MiniPerf runs a workload or reads results. Start with a local file read and reuse the same npm package in a loop.

| What you want to do | Where to start |
| --- | --- |
| Change how the HTTP engine schedules, sends, checks or reports | [Write an engine plugin in one file](engine-plugins.md) |
| See which parts are built in and how they differ from yours | [List the built-in parts](engine-plugins.md#built-in-parts) |
| Measure an operation and print its timing | [Build a Workload plugin](#measure-a-file-read) |
| Run your function for each user, request or loop item | [Call a Journey function](#call-a-function-from-a-journey-hook) |
| Share steps, page objects or scripts | [Choose a tool source](#choose-a-source-for-the-function) or [reuse a flow or Git library](#share-helpers-across-projects) |
| Import another tool’s results or add a report | [Connect a reader, aggregator, listener and reporter](#import-a-csv-and-report-failed-samples) |
| Measure queue lag or check prerequisites | [Add a monitor](#fail-the-replay-on-queue-lag) or [an installer](#check-a-prerequisite-before-running) |
| Control setup or where work runs | [Run a service or command](#run-a-service-a-command-or-a-whole-workload) or [write a provisioner](#replace-local-execution-with-a-provisioner) |
| Observe Journey events from a host program | [Subscribe to plugin hooks](#subscribe-to-journey-events-in-node) |
| Find and install a published plugin | [Use the plugin registry](#find-and-install-a-published-plugin) |
| Connect a model, browser or agent | [Inference providers](#connect-an-inference-provider), [browser sessions](#supply-a-browser-session) or [read-only MCP tools](#give-an-mcp-client-a-read-only-result-tool) |

## Measure a file read

Use Node.js 22.12 or later, npm and a POSIX shell. The bundled [extension SDK](../../packages/sdk/README.md) needs a current MiniPerf. Check `miniperf --version` after [installing the CLI](installation.md). Use a matching local package for imports.

Start in an empty directory. Scaffolding writes `package.json`, `src/index.ts` and `tsconfig.json` under `my-probe/`. Read the generated code before continuing. Installation can download dependencies. The checker executes the package with your operating system permissions.

```sh
miniperf sdk scaffold my-probe --typescript
```

Build and check the package, then install the packed copy in the parent directory. Expect `Conformance passed`. The two projects keep separate lockfiles.

```sh
(
  cd my-probe && npm install && npm run build &&
    miniperf sdk check dist/index.js && npm pack
)
npm init -y
npm install --ignore-scripts @maxoperf/miniperf ./my-probe/my-probe-0.1.0.tgz
```

Save this Workload as `run.yaml`. The package name in `settings.plugins` tells MiniPerf what to load. The manifest ID and the key under `contributions.executors` form `my-probe:hello`. The reporter uses the same ID with the key under `contributions.reporters`.

<!-- file: run.yaml -->
```yaml
settings:
  plugins: [my-probe]
  artifactsDir: results
execution:
  - executor: my-probe:hello
    scenario: probe
scenarios:
  probe: {requests: []}
reporting:
  - module: my-probe:output
```

Try the first command on its own. With default [plugin trust](https://miniperf.io/library/ref-operator.html#plugin-trust), the unsigned package fails with exit 1. Keep that attempt in a separate directory. For your reviewed development package, allow unsigned plugins for a single invocation.

```sh
miniperf -n -o settings.artifactsDir=denied run.yaml
miniperf -n --allow-unsigned-plugin run.yaml
miniperf inspect results --filter=passed --plain
```

Look for `probe: Read package.json` with the byte count and duration, then `passed transactions 1, known failures 0`. Use a fresh artifact directory for each run. Multiple retained runs in one directory make inspection ambiguous.

The executor’s `check` awaits `context.emit` with `kind: 'observation'` and `sampleKind: 'transaction'`, then returns `true` to finish. A raw event can reach a reporter without counting as a transaction. For a live view, run in an interactive terminal without `-n` and press `p` to cycle through `panels`. Use a longer workload to allow time to open the view. The [terminal panel contract](../../packages/sdk/README.md#terminal-panels) shows what `renderView` receives.

## Call a function from a Journey hook

The same package exports two named functions. Save this Journey as `books.yaml` beside `run.yaml`. The `beforeEach` hook receives the current book ID and saves a key. The next step checks that the key belongs to this user and book.

<!-- file: books.yaml -->
```yaml
version: 1
tools:
  books:
    package: my-probe
    functions: {bookKey: {}, checkBook: {}}
scenarios:
  stock:
    steps:
      - forEach: [17, 23]
        as: book
        hooks:
          beforeEach:
            - call: books.bookKey
              with: {id: "${book}"}
              save: key
        steps:
          - call: books.checkBook
            with: {id: "${book}", key: "${key}"}
            save: matched
          - assert: "matched === true"
```

Inspect the declarations offline, then compile a lock. Review the installed functions before granting execution.

```sh
miniperf project tools books.yaml --json
miniperf compile books.yaml
miniperf run books.yaml --frozen --trust-tools --json
```

The catalog lists `books.bookKey` and `books.checkBook`. Expect one completed iteration with zero failures. Omit `--trust-tools` to check the refusal. A frozen lock pins the reviewed inputs. You still need permission to execute project code.

### Choose a source for the function

Use [tool declarations](https://miniperf.io/library/ref-journey.html#tool-declarations-and-calls) to select one source per namespace. A function can run as a `call` step or at a [lifecycle event](https://miniperf.io/library/ref-journey.html#lifecycle-hooks). Declare `functions` to restrict the methods. AI access also requires `ai: true` and a [grant on the specific step](project-tools.md#let-ai-consult-a-tool).

| Source | Example | What to verify |
| --- | --- | --- |
| JavaScript or TypeScript `module` | [Build a URL before each loop item](../../examples/api/journey/loop-hooks.yaml) with [catalog.mjs](../../examples/api/journey/catalog.mjs) | Both book URLs match. Direct TypeScript files require Node.js 22.18 or later and erasable type syntax. |
| npm `package` | [Use the scaffold exports](../../examples/api/journey/sdk-hooks.yaml) | This standalone example names its package `measured-plugin`. Use `my-probe` for the package built above. |
| Page object | [Inject a page into a class](../../examples/browser/page-object/run.yaml) | Give the class `inject: [page]` and call it in a browser session. For code inside the page, [restrict script variable access](browser-sessions.md#run-reviewed-page-scripts). |
| Python, executable or HTTP | [Calculate a price and reserve stock](../../examples/browser/guided/tool-sources.yaml) | Python takes keyword arguments. The command uses stdin and stdout. HTTP uses POST. Both follow the [JSON request and result format](project-tools.md#extend-the-test). Expect a reserved amount of 240. |
| Model Context Protocol (MCP) server | [Look up stock over stdio](../../examples/api/journey/inventory.yaml) | [Inspect the namespace](project-tools.md#inspect-project-tools) before connecting. For HTTP, verify the origin, headers and allowed methods. |

For a header on every HTTP request, use [`beforeRequest` with `save: step.headers`](request-hooks.md). Use a step’s `before` hook for variables in its URL. The URL has already resolved by the time `beforeRequest` runs.

### Share helpers across projects

For reusable YAML, [call a flow](flows.md) and [pin the reviewed version](pinned-flows.md). For code, [add a library](project-tools.md#add-a-code-library) from a Git repository. The [login example](../../examples/extensions/git-library/README.md) copies `library/login.mjs` to `libraries/auth/login.mjs`. Preview a full commit SHA, review the files, then apply with the revision from that preview. Branch names and tags fail. Keep credentials out of the URL.

Declare `tools: {auth: libraries/auth/login.mjs}` in the project. Calling `auth.login` with `{user: ada}` returns `hello ada`. A later upstream commit leaves the local copy unchanged. Review changes and recompile after updating. Workspace library downloads depend on unreleased server support.

## Import a CSV and report failed samples

Unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) beside `books.yaml`. Keep the `examples` directory intact. If you start here, run `npm init -y` and `npm install @maxoperf/miniperf` in the directory containing `examples` so your project has a local MiniPerf. Review each package before installing. The following replay reads a local file and writes results without sending any requests.

The [reader](../../examples/extensions/reader-plugin/index.js) parses one observation per row. The [pipeline plugin](../../examples/extensions/pipeline-plugin/index.mjs) has an aggregator for the slowest sample and a listener for failed labels. The [reporter](../../examples/extensions/reporter-panel-hook/index.mjs) prints counts by outcome.

```sh
npm install --ignore-scripts --install-links \
  ./examples/extensions/reader-plugin ./examples/extensions/pipeline-plugin \
  ./examples/extensions/reporter-panel-hook
cp examples/extensions/reader-plugin/fixtures/good.csv .
miniperf sdk check node_modules/acme-reader-example/index.js \
  --check-reader acme:csv --data-file good.csv
```

Look for `3 valid observations`. Replace the input to the checker with `examples/extensions/reader-plugin/fixtures/malformed.csv` to see a bad row rejected. See the [reader contract and conformance suite](../../docs/reader-plugins.md) for missing data and identity checks.

Save this Workload as `replay.yaml`. The loader selects the entry under `readers` through `dataFormat`. Each entry under `aggregators` or `listeners` receives its options from `modules`. Both examples consume samples with `onSample` and write files in `postProcess`.

<!-- file: replay.yaml -->
```yaml
settings:
  plugins: [acme-reader-example, queue-pipeline-plugin, local-latency-reporter]
  aggregator: pipeline:slowest
  sampleListeners: [pipeline:failures]
  artifactsDir: replay
modules:
  pipeline:slowest: {output: slowest.txt}
  pipeline:failures: {output: failures.txt}
execution:
  - executor: external-results-loader
    dataFile: good.csv
    dataFormat: acme:csv
reporting:
  - module: latency:outcomes
```

```sh
miniperf -n --allow-unsigned-plugin replay.yaml
cat slowest.txt failures.txt
```

Expect `Outcomes failed_assertion=1 passed=2`, `slowest 40 ms` and `failed Pay`. This import completes with exit 0. The input contains a failed transaction, but this configuration sets no failure criterion. To compute your own percentiles outside a run, [merge worker observations in Node](../../examples/extensions/result-aggregator/result-aggregator.mjs).

### Fail the replay on queue lag

Add a monitor from the same package. Save this overlay as `gate.yaml`. The `monitorSources` entry reads the backlog from `lag.txt`. MiniPerf polls the source and evaluates the limit.

<!-- file: gate.yaml -->
```yaml
services:
  - module: monitoring
    pipeline:backlog:
      - {label: orders, metric: lag, unit: count}
    criteria:
      - {source: orders, metric: lag, above: 100, policy: fail}
```

```sh
printf '%s\n' 101 > lag.txt
miniperf -n --allow-unsigned-plugin --allow-monitor pipeline:backlog \
  -o settings.artifactsDir=backlog replay.yaml gate.yaml
```

Expect exit 3 and `orders.lag` above 100. Write `100` to the file and rerun with a fresh artifact directory to pass. The reader and consumers still run, replacing the two text reports. A grant to `sdk check` never authorizes workload polling. [Build a monitor from scratch](monitor-extension.md) or [run a reviewed command as a source](../../docs/monitoring-sources.md).

### Check a prerequisite before running

Use `installers` to implement a prerequisite check. Save this as `check.yaml`. The built-in `install-checker` runs the selected installer on its own.

<!-- file: check.yaml -->
```yaml
settings:
  plugins: [queue-pipeline-plugin]
modules:
  install-checker: {include: [pipeline:schema], offline: true}
  pipeline:schema: {file: schema.json, version: "2"}
services: [install-checker]
```

```sh
printf '%s\n' '{"version":"2"}' > schema.json
miniperf -n --allow-unsigned-plugin check.yaml
```

Expect `pipeline:schema: ready`. Change the file’s version to `"3"` to see the installer refuse it. Honor cancellation and the offline policy in your own `install` method.

## Run a service, a command or a whole workload

Use [the stock plugin](../../examples/extensions/extension/plugin/index.mjs) to compare three ways of starting code. Follow the [catalog walkthrough](extension.md) to measure local reads with `stock:lookup`.

| When to run | Contribution and selection | Evidence |
| --- | --- | --- |
| On demand from the CLI | `tools` with `stock:fingerprint` | The digest of the installed catalog appears on stdout. Unexpected arguments give exit 2. |
| During a workload | `services` with [`module: stock:guard`](../../examples/extensions/extension/guard.yaml) | `Catalog verified` precedes the first read. A changed digest stops startup. |
| Once per Journey loop item | Named export [`catalog.quantity`](../../examples/extensions/extension/journey.yaml) | The hook saves the stock count and the loop checks it. |

```sh
npm install --ignore-scripts --install-links ./examples/extensions/extension/plugin
miniperf tool --offline --allow-unsigned-plugin --plugin local-stock-probe stock:fingerprint
```

The [service and command guide](services.md) shows how to check the digest. The `--offline` option tells the tool to avoid downloads. The plugin still runs with your permissions.

For a service that owns temporary state, the [shared counter](../../examples/extensions/shared-state-provider/index.mjs) uses `module: example-shared-state:counter` with `namespace: orders`. Its instances share state only inside one process. Its `check` returns `true`, which can end the session. Use [coordinated state](coordinate-workers.md) for multiple workers. To run a reviewed shell command at a lifecycle event, see the built-in [`shellexec` service](../../docs/services.md).

### Replace local execution with a provisioner

A `provisioners` contribution takes responsibility for the workload. MiniPerf calls `create({plan, config}, context)` and skips local executors. The [secret provider example](../../examples/extensions/secret-provider/index.mjs) demonstrates the lifecycle with a single check. It looks up an environment variable, emits its name and length and drops the value on shutdown. It supplies no credentials to another executor.

Save this as `vault.yaml`. Put only the variable name in YAML. Use dummy data since even the length can disclose information.

<!-- file: vault.yaml -->
```yaml
settings:
  plugins: [local-secret-provider]
provisioning: example-secret:vault
modules:
  example-secret:vault: {env: DEMO_TOKEN}
```

```sh
npm install --ignore-scripts --install-links ./examples/extensions/secret-provider
DEMO_TOKEN=sample miniperf -n --allow-unsigned-plugin vault.yaml
```

Expect one sample and exit 0. With `DEMO_TOKEN` unset, preparation fails with `Secret DEMO_TOKEN is not set`. A provisioner that allocates workers must stop them on cancellation and release resources even after a failed start.

For a bearer token in a request, use a [Journey secret binding](../../examples/ai/secret-binding/catalog.yaml). It keeps the token out of YAML while the built-in executor sends the request.

## Subscribe to Journey events in Node

The reporter package from the CSV example also contributes `hooks`. Pass the installed package name in `plugins` to `runJourney` to subscribe. This runs the package’s event handlers in addition to the YAML loop hook. Save the following as `hooks.mjs` next to the compiled `books.yaml`.

```js
import { runJourney } from '@maxoperf/miniperf';
import { randomUUID } from 'node:crypto';

const result = await runJourney('books.yaml', {
  signal: AbortSignal.timeout(10000),
  directory: '.miniperf/results/' + randomUUID(),
  plugins: ['local-latency-reporter'],
  frozen: true,
  trustTools: true
});
console.log(result.completed, result.failed);
```

For this local run only, allow the unsigned reporter package. The separate `trustTools` option authorizes the named Journey functions.

```sh
MINIPERF_ALLOW_UNSIGNED_PLUGINS=1 node hooks.mjs
```

Expect `Hook afterRun`, `Hook teardown` and `1 0`. Remove the `plugins` line and the two hook messages disappear. To observe compilation, pass `plugins` to `compileJourney`. Subscribe only to the [events](https://miniperf.io/library/ref-journey.html#plugin-hook-events) you need and make cleanup safe to repeat. Managed workers refuse these plugin hooks.

## Connect an inference provider

For a supported model endpoint or installed agent, [select a built-in provider](choose-provider.md). To support a different request or response format, declare `assistant:inference` and add a versioned `inferenceProviders` entry. The [chat adapter](../../examples/ai/inference-provider/index.mjs) builds a request, calls the host’s `post` function and yields text followed by a completion event.

Check the adapter and preview a local request. This preview needs no model server and sends no prompt.

```sh
npm install --ignore-scripts --install-links ./examples/ai/inference-provider
miniperf sdk check node_modules/local-inference-provider/index.mjs --capabilities assistant:inference
```

Then [preview an assistant request](../../docs/inference-providers.md) with the plugin `local-inference-provider` and its entry `example:chat`. Check `preview.selection.id` for `example:chat`. Review the endpoint, prompt, context and digest before [authorizing delivery](../../docs/inference-providers.md). Sending requires a compatible server and permission to disclose those inputs. The example implements `author`, `diagnose` and `explain` only.

For [Journey compilation and runtime evaluation](../../docs/inference-providers.md#compile-and-run-journeys), implement the corresponding `compile` or `runtime` operation. Use `--compile-provider` or `--runtime-provider` with the selector `'plugin:PACKAGE#MANIFEST:ENTRY'`. Naming the provider authorizes it immediately. Runtime screenshots require vision support. An unsupported operation fails without switching providers.

If you embed MiniPerf, you can also supply [separate compiler and evaluator objects](../../examples/api/journey/providers.mjs) or [a host for native API decisions](native-api.md#build-a-custom-host-or-test-offline).

For [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), a provider plugin needs `runtime` even for text-only HTTP evidence. In a Node host, supply a [Node evaluator with `decideControl`](../../docs/api-runtime.md#return-a-typed-decision). Run the [local order example](../../examples/ai/flow-control/README.md) to check a successful false answer. A string such as `"false"` fails the boolean check and neither branch runs. Correct the type and verify the shop log before you retry.

## Supply a browser session

The [browser probe](../../examples/extensions/browser-provider/index.mjs) is a Workload executor. Load `local-browser-provider` in `settings.plugins` and set `executor: example-browser:probe` with a reviewed `url` on the execution. It emits a raw `page` event. A live probe requires `playwright-core` and its Chromium build. Its [launcher tests](../../examples/extensions/browser-provider/README.md) use a fake browser and check cleanup even when navigation fails.

For a Journey, [choose a session provider](browser-sessions.md#manage-browser-sessions-from-node) to launch a browser or attach to one. In a Node host, implement `BrowserSessionProvider` to integrate a third-party browser service. This local example adds a one-minute lease limit to the built-in attached provider. Save it as `lease.mjs`.

```js
import { BrowserSessionManager, attachedSessionProvider } from '@maxoperf/miniperf';

const attached = attachedSessionProvider('chromium', 'http://127.0.0.1:9222');
const lab = {
  ...attached,
  id: 'lab',
  kind: 'third-party',
  capabilities: () => ({ ...attached.capabilities(), maxLeaseMs: 60000 })
};
const sessions = new BrowserSessionManager([lab]);
console.log(sessions.report());
const session = await sessions.launch('lab', {browser: 'chromium', leaseMs: 30000},
  AbortSignal.timeout(5000));
await sessions.close(session.id);
```

Run `node lease.mjs` and check for `maxLeaseMs: 60000`. Try `leaseMs: 60001` to see the manager reject it. This checks lease handling only. The attached provider records an endpoint without opening a connection or shutting down the external browser. For a live run, supply an authorized endpoint, use it before closing the session and keep it private. Anyone who can reach the endpoint can control that browser.

## Give an MCP client a read-only result tool

To let an agent inspect the CSV replay, declare `mcp:read` and register `mcpTools`. The [latency budget tool](../../examples/integrations/mcp-result-tools/index.js) compares a filtered p95 with a budget. MiniPerf resolves the file inside the workspace and passes a redacted summary to `evaluate`.

```sh
npm install --ignore-scripts --install-links ./examples/integrations/mcp-result-tools
miniperf sdk check node_modules/example-miniperf-latency/index.js --capabilities mcp:read
```

Configure your [MCP client](mcp.md) to start this stdio server from the parent project. The explicit `--plugin` applies to this session.

```sh
miniperf mcp --workspace . --allow-unsigned-plugin --plugin example-miniperf-latency
```

Find `plugin.latency.budget` in `tools/list` and call it with these arguments.

```json
{"path":"replay/maxoperf-kpis.ldjson","options":{"budgetMs":15}}
```

Expect `p95Ms: 40` and `overBudget: true`. A negative budget fails input validation. For a tool that checks project validity instead, use [`source: 'diagnostics'`](../../packages/sdk/README.md#read-only-mcp-tools). Read-only describes the data contract. The worker runs with your account’s operating system permissions.

## Check compatibility before sharing

- Keep `manifest.packageVersion` equal to the npm package version. Check `sdkVersion` against the host SDK. The CLI and SDK have separate versions. Test the installed copy, then try the [upgrade and rollback example](../../examples/extensions/deployment/README.md).
- Treat `sdk check` as one test. It executes plugin code and checks selected contracts. Run the actual consumer with a passing and a failing fixture too. For a public package, [verify its signature and signer](https://miniperf.io/library/ref-operator.html#plugin-trust) before use.
- The loader warns with `MINIPERF_PLUGIN_DEPRECATED_KIND` and ignores `generators`, `converters` and `providers`. Choose an executor, reader, command tool or one of the specific provider interfaces above.
- Check [native driver support](../../docs/native-api-parity.md) before exporting a Journey. For [frozen local native HTTP controls](https://miniperf.io/library/ref-cli.html#native-ai-control-exports), the host can call reviewed project and control hooks. Other lifecycle hooks and arbitrary plugin code have no native translation. For engine-specific code, [run your own script](k6.md), [select a JMeter plugin](../../docs/native-tools.md#jmeter-plugins) or [add a native assertion plugin](native-api.md#use-a-plugin-in-an-existing-script) to a supported engine.
- Check [managed project restrictions](../../docs/maxoperf.md) before transfer. Local package installation, tool trust and workload permissions do not authorize a hosted run.

For integrations outside a test, use the [Node execution API](project-tools.md#use-the-node-api), [editor and language server](../../docs/editor.md), [shared compiler](../../docs/ai-compiler.md#shared-compiler-pieces) or [read-only visual assertion host](../../docs/runtime-assertion.md).

## Find and install a published plugin

Search the curated registry, review what a plugin may do, then install it. Only signed packages install, and MiniPerf never runs a package's install scripts.

```sh
miniperf plugin search checkout
```

`search` prints each match with its summary and kinds. `install` first shows the package, its publisher, the capabilities it requests and what it contributes. Without `--yes` it stops after that preview and installs nothing, so a script or agent cannot grant capabilities silently.

```sh
miniperf plugin install checkout-asserts --yes
```

After the install, add the printed package name to `settings.plugins` in your Workload. The plugin in the recording adds a `checkout-asserts:summary` reporter. Save this as `shop.yaml` to run it against the local Books server from the [load lab](../../examples/engines/load-lab/server.mjs).

<!-- file: shop.yaml -->
```yaml
settings:
  plugins: [checkout-asserts]
execution:
  - concurrency: 1
    iterations: 5
    scenario: shop
scenarios:
  shop:
    requests: ['http://127.0.0.1:8787/?item=atlas']
reporting:
  - module: checkout-asserts:summary
```

```sh
miniperf run shop.yaml
```

`list` shows the plugins in the project and whether their signature verifies against a trusted key.

```sh
miniperf plugin list
```

Run `miniperf plugin update` to move an installed plugin to the latest compatible version. An update that asks for a new capability needs `--yes` again. Remove one with `miniperf plugin remove NAME`. Check a local package folder with `miniperf plugin verify PATH`. To install a package you built, use `miniperf plugin install --file PACKAGE.tgz`. Sign it first, as in [plugin trust](https://miniperf.io/library/ref-operator.html#plugin-trust).

See the [CLI reference](https://miniperf.io/library/ref-cli.html#plugin-registry-commands) for every flag.
