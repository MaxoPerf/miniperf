# miniperf SDK

See [Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) to choose between a project tool, a lifecycle hook and an SDK plugin.

The SDK provides TypeScript contracts for extension manifests, lifecycle modules, reporters, panels, installers, providers and tools. Starting with MiniPerf 0.1.1, run `npm install -g @maxoperf/miniperf` for the CLI and use `@maxoperf/miniperf` as the peer dependency of an extension. The generated project declares this dependency. The public SDK entry point is `@maxoperf/miniperf/sdk`. Only check trusted plugins because the checker loads and exercises their code. A plugin package is an ESM default export with `manifest` and `contributions`; contribution IDs are exposed by the host as `manifest-id:contribution-id`. Use lowercase letters, digits, `.`, `_` or `-` for IDs, starting with a letter or digit.

Extensions are JavaScript or TypeScript packages. Python and JVM extensions are not supported: a Python or Java tool can only be reached as a project tool (`--python`, `--command`) or through an HTTP or MCP endpoint, never as an in-process executor, reporter, service or provider.

Examples that build and verify offline sit in the repository checkout: `examples/ai/secret-binding`, `examples/performance/shared-state`, `examples/browser/browser-selection`, `examples/browser/page-object` (a Playwright page object called from a journey) and `examples/extensions/extension`, plus the provider plugins `examples/extensions/secret-provider` (a provisioner that uses a secret without emitting it), `examples/extensions/shared-state-provider` (a namespaced shared counter released on shutdown) and `examples/extensions/browser-provider` (one page per check, closed on success, failure and cancellation). `examples/extensions/reader-plugin` reads a result format, `examples/integrations/mcp-result-tools` adds a read-only MCP tool, `examples/extensions/reporter-panel-hook` adds a reporter, panel and hook, `examples/ai/inference-provider` adds a model provider, and `examples/extensions/pipeline-plugin` adds a monitor source, aggregator, listener and installer. Each example's `package.json` can be packed with `npm pack` and installed in another project.

Create a starting plugin in a new directory:

```sh
miniperf sdk scaffold hello-extension
cd hello-extension
npm install
miniperf sdk check ./index.js
```

The default JavaScript scaffold emits a raw `request` event for its reporter. To build a TypeScript plugin that contributes a measured transaction to the CLI's KPI stream, generate the TypeScript template.

```sh
miniperf sdk scaffold measured-plugin --typescript
cd measured-plugin
npm install
npm run build
miniperf sdk check dist/index.js
npm pack
```

The template uses strict TypeScript and packages the compiled ESM entry, declarations and source map. The compiler and Node types are development dependencies. The `hello` executor reads its own installed `package.json`, times that read, and emits one `observation` with the execution's `scenarioId`, display name and measured bytes. Its `output` reporter prints the measurement, and its `overview` panel provides a terminal view.

In a separate project, install the resulting tarball alongside the runner and SDK.

```sh
npm install @maxoperf/miniperf ../measured-plugin/measured-plugin-0.1.0.tgz
miniperf sdk check node_modules/measured-plugin/dist/index.js
```

A run refuses an unsigned plugin unless you opt in with `--allow-unsigned-plugin` or `settings.pluginTrust.allowUnsigned: true`. Opt in only for code you trust, such as a plugin you are developing.

Save this configuration as `run.yml` in that project.

```yaml
settings:
  plugins: [measured-plugin]
  artifacts-dir: artifacts
execution:
  - executor: measured-plugin:hello
    scenario: package-read
    scenario-id: file-scope
scenarios:
  package-read: {}
reporting:
  - module: measured-plugin:output
```

```sh
miniperf run.yml --allow-unsigned-plugin
miniperf inspect artifacts --filter=passed
```

The inspection reports one passed transaction. The reporter's byte count comes from the actual installed file, and the retained KPI gives its measured duration in milliseconds. A measured event uses `kind: 'observation'` and declares `transaction`, `step` or `request` in both the event's `sampleKind` and the manifest's `sampleKinds`. Raw event kinds also remain available to reporters.

To check configuration fixtures and a previous lockfile, run the checker from the installed project.

```sh
miniperf sdk check node_modules/measured-plugin/dist/index.js \
  --valid valid-config.json --invalid invalid-config.json \
  --previous-lock previous-package-lock.json
```

`--valid` and `--invalid` point to JSON configurations that the checker verifies against the manifest schema. Without `--valid`, the checker uses `{}` when the schema accepts it, then tries the first `configSchema.examples` entry if the empty configuration is invalid. `--capabilities` lists available capabilities separated by commas. Omit it if none are available. `--lock` selects a package-lock file (default `package-lock.json`). The check compares installed versions with that lock. When `--previous-lock` is supplied, it checks that the prior SDK version satisfies the plugin's range and is no newer than the installed SDK; this is version evidence, not proof the plugin ran with the earlier SDK.

The check runs each executor until it completes, up to 100 checks, and gives each callback two seconds. It awaits emitted samples through an observer delayed by five milliseconds, with a maximum of eight pending samples. It invokes reporters and panels, reports callback failures, and invokes shutdown and post-processing after a created instance fails. Run the check in a separate process: it executes plugin code and a timeout cannot forcibly stop arbitrary JavaScript. Schema inputs and previous-lock evidence are optional for exploratory checks; supply them for those assertions.

A lifecycle module's `create(config, context)` returns an instance. The host can call `prepare`, `startup`, `check`, `shutdown`, and `postProcess` with the context. `check` returns `true` when the instance is done. Await `context.emit` for backpressure, observe `context.signal` for cancellation, and report errors through the host. The optional `context.provenance` contains the configuration source and path. The host waits up to 60 seconds for each `onSample`, `check`, `shutdown`, `postProcess` and reporter `flush` call of a plugin. A call that does not settle fails the run, and the other modules still shut down. An executor, reader or provisioner `check` can run its whole workload before it returns, so its 60 seconds start only when the run starts to stop. Change the limit with `settings.plugin-timeout`, for example `-o settings.plugin-timeout=5m`, or with `pluginTimeoutMs` on `runSession`. `prepare` and `startup` have no limit.

A manifest declares the installed package version, supported SDK semver range, JSON Schema for the config supplied to lifecycle contributions, hooks, sample kinds, controls and required host capabilities. The host checks compatibility and capabilities before registration and checks config against the schema on creation. Plugin packages must be explicitly configured and installed in the project; loading a plugin executes developer-supplied code.

An executor that emits `failed-exchange` events while `captureErrorBodies` is on lists `capture:error-bodies` (`ERROR_BODY_CAPTURE_CAPABILITY`) in `optionalCapabilities`. Without it the run records a diagnostic saying capture is unavailable, and observations are unchanged.

Select a custom result aggregator with `settings.aggregator` and add listeners with `settings.sample-listeners`. Each entry names an installed contribution such as `example:latency`. Set its options under `modules` using the same name. The host calls `create(config, context)`, manages the returned instance's lifecycle, and awaits its `onSample(event, context)` for each result. A listener can accumulate state and write its report during post-processing. The host keeps captured HTTP bodies in the separate evidence artifact and rejects recursive emission through the callback context.

A plugin provides these under `contributions.aggregators` and `contributions.listeners`.


## Contribution kinds

`contributions.services` adds services that live for a run, `contributions.reporters` adds reports, `contributions.executors` adds workload engines, `contributions.panels` adds terminal views and `contributions.inferenceProviders` adds AI providers. [Engine parts](#engine-parts) replace or extend the HTTP engine. The sections below cover the other kinds.

## Engine parts

Engine plugin contracts are in preview. They may change in a minor release, with a changelog entry. Engine plugins run in local MiniPerf only. A managed run refuses them before it loads them, and browser and script driver scenarios do not take every part.

Start with one TypeScript file next to the journey. It needs no package and no build, and Node.js 22.18 or later.

```sh
miniperf sdk scaffold ./plugins/burst.ts --kind scheduler
miniperf sdk check ./plugins/burst.ts
```

`scaffold --kind` never overwrites a file. The file exports `contributions`, and its name without the extension is the plugin ID. A journey lists the file under `plugins` and names a part as `{plugin: "burst:waves", with: {...}}`. A run imports a project file, or a package that the journey names, only with `--trust-tools`, so review it first. An installed package also keeps its signature check. A package that you name with `--plugin` needs only the signature.

| `--kind` | Contribution | Part it writes | Journey key | What `sdk check` proves |
| --- | --- | --- | --- | --- |
| `scheduler` | `schedulers` | `waves` | `execution[].scheduler` | `admit` returns a boolean and stops within 2 seconds of an abort |
| `transport` | `transports` | `node` | `scenarios.X.transport` | GET and POST against a loopback server keep status, headers and body bytes. Abort and a refused connection reject |
| `request-hook` | `requestHooks` | `header` | `scenarios.X.requestHooks` | Changes apply to the request it receives, and the origin, method and presence of a body stay |
| `step` | `steps` | `echo` | `- plugin: burst:echo` | Runs with its sample options and stops within 2 seconds of an abort |
| `extractor` | `extractors` | `field` | `extract.NAME` | Returns a value, not a promise, and handles an empty body |
| `check` | `checks` | `status` | `assert[]` | Returns `true` or a reason, not a promise, and handles an empty body |
| `data-source` | `dataSources` | `users` | `datasets.X` | `row(0)` twice gives equal rows and `row(length)` is undefined |
| `output` | `listeners` | `csv` | `outputs[]` | Receives a sample and closes |

`sdk check` runs the plugin code, so check only code you trust. Sample options come from the first entry of a part's `schema.examples`, or `{}`. Outputs receive the plugin options, from `--valid` or `configSchema.examples`. A packaged plugin without either skips its outputs when it has something else to check. Each asynchronous call has 2 seconds. Extractors, checks and `row` are synchronous, so no time limit can stop them. A passing check cannot prove that a plugin is correct under load.

`close` must release every timer and connection. `miniperf ci` has no `--trust-tools` and no `--plugin`, so it refuses a journey that names plugins. A CLI older than these contracts answers `Invalid contribution kind`.

The [engine plugin guide](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/engine-plugins.md) starts with one file. The [engine plugin example](https://github.com/MaxoPerf/miniperf/tree/main/examples/extensions/engine-plugin) has one part of every kind.

## Hooks

`hooks` contributions run at journey project events (`beforeRun`, `afterRequest`, `onFailure`, `onCancel`, `teardown` and the rest of the project event list). Each hook subscribes with `events`, orders itself with `priority` (lower first, then by id), and may set `timeoutMs`, `retries` (0 to 5) and `onFailure: 'skip'`. `permissions` must be a subset of the manifest `capabilities`.

A failing hook ends a `before` phase. Cleanup events (`after*`, `onFailure`, `onCancel`, `teardown`) run every hook on a fresh timeout-only signal even after cancellation, then report the first failure. `run` gets one `PluginHookContext`: `event`, `attempt`, `signal`, `draining` (true for cleanup events), `scope` and `permissions`. It carries a copy of the run and user only, never secrets or environment bindings. Hooks run in local runs; a managed worker refuses them.

```ts
hooks: { gate: { events: ['beforeRun'], priority: -1, timeoutMs: 5000, run: ({attempt, signal}) => {} } }
```

## Provisioners

`contributions.provisioners` replaces where a configuration runs. Each entry has `create({plan, config}, context)` and returns a lifecycle instance. Select it with `provisioning: <plugin id>:<provisioner id>` in a configuration that lists the plugin. MiniPerf then creates no local executors. It calls the instance's `prepare`, `startup`, `check` until it returns `true`, `shutdown` and `postProcess`, and your instance starts, observes and stops the work. Honor `context.signal` and release what you allocated in `shutdown`, including after a failed start. Monitor criteria follow the same lifecycle as other services. Running a provisioner executes its code with your account's access.

## Kinds MiniPerf does not call yet

The `generators`, `converters` and `providers` contribution kinds are deprecated: plugins built for 0.1.0 still load, with a `MINIPERF_PLUGIN_DEPRECATED_KIND` warning, but no MiniPerf command calls them and they are never registered. Use an executor, a reader or a command tool to run code today.

## Result readers

`contributions.readers` adds a result format to `external-results-loader`. A reader is a `LifecycleModule`: `create` receives `data-file` and the module settings, and `check` emits observations with `await context.emit(...)` until it returns `true`. Select it with `dataFormat: <plugin id>:<reader id>`. The MiniPerf import guide has an example and the required fields under "Read your own format with a plugin".

Check one reader against a sample file with `miniperf sdk check index.js --check-reader acme:csv --data-file results.csv`. The check runs the reader to the end and fails if it emits an invalid event, more than 8 events without awaiting them, or nothing at all. A plugin that contributes only readers needs both options.

## Monitor sources

Use a CLI that lists `--monitor` under `miniperf sdk --help`. Create a file reader, review its code and check it in the new package directory.

```sh
miniperf sdk scaffold lag-reader --monitor
cd lag-reader
npm install
printf '%s\n' 1000 > orders.txt
miniperf sdk check index.js --allow-monitor lag-reader:file
```

For TypeScript, add `--typescript` to the scaffold command. Run `npm run build` after installing and check `dist/index.js`. The shorter forms `-monitor`, `-typescript` and `-allow-monitor` work too.

Register a `MonitorSourceFactory` under `contributions.monitorSources`. Its synchronous `create(config, { timeoutMs })` returns a function that accepts an `AbortSignal` and resolves to a finite number, or to an observation `{ value, ts?, unit?, labels?, quality? }` (or a list of them). `ts` is epoch seconds, `unit` is one of the host units, `labels` split the signal into series, and `quality: 'stale'` or `'partial'` records a gap instead of a value. A future or too-old `ts` is a gap as well. Labelled rows add a trailing series column to the CSV. Throw when a reading is unavailable. Attach `close()` to the function to release connections. The host owns the polling schedule, timestamps, units, CSV and verdicts.

The check exercises one named source per invocation. It verifies the manifest, dependency versions and configuration, takes one reading, then repeats the call with a cancelled signal and expects rejection. The checker allows two seconds per call and invokes a supplied `close()` even after a failed reading. Empty `orders.txt` to see the poll fail. A passing result cannot certify cancellation during I/O or isolation from arbitrary plugin code. Run checks in a disposable process with trusted fixtures.

For a plugin with other contributions, omitting the grant skips monitor polling and retains the other checks. The module still loads and other hooks can execute. A checker grant never carries into a workload.

## Installers and command-line tools

Register a prerequisite under `contributions.installers` with an `install(config, context)` method. The method receives the options at `modules["manifest-id:installer-id"]`, validated against the manifest's `configSchema`. The built-in `install-checker` service accepts these names in its `include` and `exclude` lists. For an installed package named `example-tools` whose manifest ID is `example`, a check can look like this.

```yaml
settings:
  plugins: [example-tools]
modules:
  install-checker:
    include: ["example:formatter"]
    offline: true
  example:formatter:
    version: "1.2.0"
services: [install-checker]
```

The host supplies the project directory, an abort signal, `interactive: false`, and the effective `offline` flag. The installer must respect cancellation, avoid prompting, and use only already available local prerequisites in offline mode. It must verify the installed executable with a real probe before resolving. Throw an error when the requested version, integrity check or probe fails. The checker reports each failed tool and exits unsuccessfully.

Register a command under `contributions.tools` with a `run(args, context)` method. Invoke it from the consumer's project directory with an explicit package and namespaced tool name.

```sh
miniperf tool --offline --plugin example-tools example:format -- --check "file with spaces.txt"
```

The command receives the remaining arguments individually. The first `--` after the name is an optional delimiter. The host supplies the working directory in `context.projectDir`, the download policy in `context.offline`, and `context.interactive` based on whether stdin and stdout are terminals. Observe `context.signal` when running child processes. Write command output and diagnostics to stdout and stderr. The host writes events passed to `context.emit` as JSON lines on stderr. Return an integer between 0 and 255 to set the CLI exit code. The SDK conformance check verifies that each declared installer exposes `install()` and each command exposes `run()`. Use the installed package with the CLI to exercise those methods.

## Read-only MCP tools

Declare `mcp:read` in the manifest's `capabilities` and export a named entry under `contributions.mcpTools`. Its `schemaVersion` is `1.0.0`. Set `source` to `results` or `diagnostics`. Provide a description and a JSON Schema object for the caller's `options`. The host supports up to 32 named string, number, integer or boolean properties, required keys, descriptions, numeric bounds, and string-length bounds. Set `additionalProperties` to `false`. Each tool can add its own typed options without changing the built-in commands.

Implement `evaluate(options, {data, signal})` and return a JSON object. With `source: 'results'`, `data` contains the host's redacted KPI summary for the requested file and cohort. With `source: 'diagnostics'`, it contains `valid` and `diagnostics`. The host owns the workspace-relative `path` and the optional result `filter`. Put developer parameters under `options`. Treat received strings as data. Use `signal` to cancel pending work.

The [latency budget package](https://github.com/MaxoPerf/miniperf/blob/5f07aaeeb219a969adbc28f3a1f590697fbc5832/examples/integrations/mcp-result-tools/index.js) is a complete example. From a checkout, pack it, install the tarball in a project with `@maxoperf/miniperf` 0.1.1 or later installed locally, then start the server in that project.

```sh
npm pack ./examples/integrations/mcp-result-tools --pack-destination /tmp
cd /path/to/project
npm install /tmp/example-miniperf-latency-1.0.0.tgz
miniperf sdk check node_modules/example-miniperf-latency/index.js --capabilities mcp:read
miniperf mcp --workspace . --plugin example-miniperf-latency
```

A client lists `plugin.latency.budget`, including its input schema. Names use `plugin.<manifest-id>.<contribution-id>`. Repeated or ambiguous names fail registration. Launching the server explicitly enables the named installed package for that session. Install trusted packages. The host calls their code in disposable Node workers, which retain the local account's operating-system permissions.

The host accepts four concurrent extension calls per session and rejects additional calls while those slots are occupied. Each call has a five-second deadline and accepts up to 16 KiB of arguments. The selected data and returned JSON object each have a 64 KiB limit. Discovery accepts up to 16 packages and 64 tools within ten seconds. Discovery and evaluation use separate workers, so each evaluation must initialize its own state.

### Terminal panels

Press `p` to open the next installed panel. Implement `renderView(selection, signal)` to show the selected scenario's sample count, known failures, p95 and p99. The `panel-selection@1.0.0` schema includes the sample tier, outcome filter, window and inclusive/exclusive UTC millisecond bounds. A null count means that the outcome breakdown is unavailable. A null percentile means timing is unavailable. The percentiles come from the same merged histogram as the terminal detail pane.

Each invocation loads the installed package in a fresh worker. Return up to 16 KiB of plain text within five seconds. Escape, changing selection or closing the terminal cancels the view. A panel can await the supplied signal during an expensive operation. A worker that stalls is terminated and the workload continues. Earlier extensions using `render(context)` retain their in-process lifecycle context and should return promptly.

### Reporter lifecycle

A reporter can implement any of `prepare`, `startup`, `check`, `shutdown` and `postProcess`, alongside `onSample` and `flush`. Include `reporter:lifecycle` in the manifest's required capabilities when the extension depends on these hooks. Hosts without the capability reject the extension before registration. A reporter that implements only `onSample` or `flush` continues to receive those callbacks.

With a custom provisioner, preparation visits the aggregator and listeners, services, provisioner, then reporters. Startup visits services, aggregator and listeners, reporters, then provisioner. Each poll checks the provisioner, aggregator and listeners, services, then reporters. A true return completes the run after the remaining checks in that pass. An exception stops the pass. Shutdown and post-processing each visit the provisioner, aggregator and listeners, reporters, then services. Modules that started receive shutdown, and modules that entered preparation receive post-processing. The host drains sample delivery and seals results before flushing reporters. Built-in service finalizers that consume the final verdict run after that flush.

Local execution has a separate scheduler for prerequisite services, unpacking inputs and admitting executors. It polls service, listener and reporter hooks alongside active executions. A short local workload can finish between polls. Observe the context signal and release active resources in shutdown when a run ends early.

## Export a journey function

A named export can serve a YAML step or lifecycle hook alongside the default plugin. The TypeScript scaffold includes `bookKey` and `checkBook`. Here is a separate example for a per-user hook.

```ts
import type { JourneyTool } from '@maxoperf/miniperf/sdk';

export const userKey: JourneyTool<{ prefix: string }, string> = (args, ctx) => {
  ctx.signal.throwIfAborted();
  if (typeof args.prefix !== 'string' || !ctx.user) throw Error('Expected prefix and user');
  return args.prefix + ctx.user.id;
};
```

In a project that has installed your package, declare the package name in `tools`. This example uses `measured-plugin` with the extra export above.

```yaml
tools:
  keys:
    package: measured-plugin
    functions: {userKey: {}}
hooks:
  beforeUser:
    - call: keys.userKey
      with: {prefix: "reader-"}
      save: key
scenarios:
  demo:
    steps:
      - assert: 'key === "reader-1"'
```

The example assumes one user and one iteration. Review local code before running with `--trust-tools`. Hook context includes `hook.scope` and `hook.event`. The optional `phase` field identifies compile or runtime model consultations. Plain calls and hooks omit it. Pass a browser page type as the third type parameter if needed. Access to an open page depends on where the host invokes the function. Runtime validation and cancellation remain the function's responsibility.

## Deploy and stay compatible

The deployment example in `examples/extensions/deployment` of the repository installs a packed plugin offline, checks its `sdkVersion` range and restores the previous release when the host refuses the new one.
