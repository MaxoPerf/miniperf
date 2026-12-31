# Command line

Use `npx @maxoperf/miniperf --help` for one command or `npm install -g @maxoperf/miniperf` to install the executable used below. Commands that use the shared parser also accept one-dash long options. Use double dashes for `browser serve`, `secret` and the unsigned plugin override.

## Choose a command

| Task | Entry point |
| --- | --- |
| Start a project or record a session | `init`, `record` |
| Verify the environment | `doctor`, `ai discover`, `ai probe` |
| Plan, compile and run steps | `plan`, `compile`, `run` or the journey filename |
| Run a workload | Supply one or more files, a URL, a script or saved results |
| Review dependencies or export a project | `project` |
| Work with MaxoPerf | `cloud` |
| [Replay monitor checks](modules.md#offline-monitor-replay) | `monitor replay FILE` |
| Check a project with line and column | `check miniperf.yaml --json` |
| Repeat the check or plan after each save | `watch [check\|plan] miniperf.yaml` |
| Move scenario steps into a flow | `flow extract miniperf.yaml --scenario NAME --steps 2-4 --name FLOW` |
| Serve editor completion and navigation | `lsp --stdio` |
| Pause a local run before a step | `run miniperf.yaml --break STEP` |
| Call one declared tool method | `project tools try NAMESPACE.METHOD --args JSON --trust-tools` |
| Declare a tool | `project tools add NAMESPACE --module FILE --function NAME` |
| Run affected files in CI | `miniperf ci --since origin/main --format junit,sarif` ([guide](../../docs/ci.md)) |
| Read results | `inspect` for the last run, or `inspect DIR` |
| Compare two runs | `inspect --compare [DIR]` |
| Write a report page | `inspect --html FILE` |
| List result readers | `inspect --formats --plain` for a terminal or `inspect --formats --json` for scripts |
| Integrate agents | `assistant`, `assistant hosted`, `mcp` |
| Extend MiniPerf | `sdk scaffold`, `sdk check`, `tool` |

To run a journey file after one approval, use `cloud run FILE` ([guide](../guides/launch.md#run-a-file-after-one-approval)). The longer path below registers a revision and keeps its review file.

For `cloud register`, choose `--region REGION --workers N` for one managed region or `--regions JSON` or `--regions @regions.json` for [ordered AWS placements](../guides/launch.md#register-load-across-aws-regions) on a version 2 load plan. Registration only saves a test with `--apply`. Review the exact load with `cloud run` before authorizing a launch.

### Project and session commands

| Command | Purpose |
| --- | --- |
| `miniperf monitor` | Replay recorded monitor checks with `monitor replay`. |
| `miniperf bench` | Run the repository benchmark corpus with `bench run` or diff two summaries with `bench compare`. Checkout only; see [bench](../../docs/bench.md). |
| `miniperf sdk` | Create a plugin from an SDK template with `sdk scaffold` and test it with `sdk check`. |
| `miniperf cloud` | Exchange projects and results with MaxoPerf, review a managed run or authorize a launch. |
| `miniperf project` | Inspect, validate, freeze and pack a project, or [write parts of it from words](#write-parts-of-a-project-from-words). `project write "WORDS"` takes `--into FILE` and `--kind requests\|load\|criteria`. |
| `miniperf doctor` | Check the environment before a run. |
| `miniperf ai` | Discover, probe and choose AI providers. |
| `miniperf tool` | Run a command contributed by a plugin. |
| `miniperf plugin` | Find, install, update and remove signed plugins from the [registry](#plugin-registry-commands). |
| `miniperf judge` | Score a labelled corpus of responses with the judge and report where it disagrees. |
| `miniperf inspect` | Read saved results and evidence. [Options](#inspect-options). |
| `miniperf assistant` | Explain saved results locally or with an installed agent. |
| `miniperf mcp` | Serve the MCP tools over standard input and output. |
| `miniperf plan` | Show what a project would do without sending requests. |
| `miniperf compile` | Write the reviewed lock for AI steps. |
| `miniperf run` | Run a journey, a workload, a URL, a JMeter `.jmx` plan or a k6 `.js` script. A plan or script keeps its own load. |
| `miniperf runtime` | [Run a reviewed native export](#native-ai-control-exports) with a scoped loopback host. |
| `miniperf jmx2yaml` | Convert a JMeter plan to YAML. |
| `miniperf soapui2yaml` | Convert a SoapUI project to YAML. |
| `miniperf swagger2yaml` | Convert a Swagger description to YAML. |
| `miniperf init` | Write a browser or API starter project without replacing a file. |
| `miniperf record` | Record a browser or API session into a project, or import an existing capture with `--from har FILE`, `--from session FILE` (saved `{url, events[]}`) or `--from openapi FILE --example NAME`. |
| `miniperf check` | Report problems with line and column. |
| `miniperf watch` | Repeat the check or plan after each save. |
| `miniperf flow` | Move scenario steps into a shared flow with `flow extract`. |
| `miniperf lsp` | Serve editor completion and navigation. |
| `miniperf import` | Record existing result files and export a report without running load. |
| `miniperf secret` | `set`, `list` or `rm` locally stored secrets. |
| `miniperf browser` | Manage local browsers and [existing remote sessions](../guides/browser-sessions.md#control-an-existing-remote-session). |
| `miniperf connect` | Expose declared capabilities to a remote agent, deny by default. |

### Plugin registry commands

| Command | Purpose |
| --- | --- |
| `plugin search QUERY [--kind KIND] [--json] [--offline]` | Match registry entries by name or summary; `--kind` filters by contributed kind. `--offline` reads the cached index. |
| `plugin list [--json]` | List plugins installed in the project and whether each signature verifies. |
| `plugin list --built-in [--json]` | List the parts that ship with MiniPerf, one kind and id per line: Workload modules, journey parts, AI and browser session providers, report readers and MCP tool areas. They form the plugin `miniperf`, which is always loaded and needs no `plugins` entry. In a Workload file a module name such as `jmeter` means `miniperf:jmeter`. AI providers, browser providers and report formats take the short name only. |
| `plugin verify PATH` | Check a package folder's signature and manifest without running its code. |
| `plugin install NAME[@VERSION] [--yes] [--file PATH]` | Preview the package, publisher and capabilities, then install it. Without `--yes` nothing is installed. `--file` installs a local tarball. |
| `plugin update [NAME] [--yes]` | Move to the latest compatible version. A new capability needs `--yes`. |
| `plugin remove NAME` | Uninstall a plugin. |

`MINIPERF_PLUGIN_REGISTRY_URL` replaces the default registry index URL. Unsigned packages never install. See [Find and install a published plugin](../guides/install-plugins.md#find-and-install-a-published-plugin).

## Native AI control exports

Use `miniperf runtime serve` and the matching native plugin. Review the [seven engine prerequisites](../../examples/engines/load-lab/README.md#compare-the-seven-targets) and choose one scenario, one execution, fixed users and iterations, and a `driver` matching `--executor`. Keep monitors, external bindings and credentials out of the journey. Browser exports also exclude tools and hooks.

In native HTTP control plans, give each request an expected status. Omit request retry and cleanup. Other runtime AI steps can only assert without tools. Combining controls with `act`, `type`, `read` or assertion tools fails before export. To stagger fixed users, set `rampUp` (alias `ramp-up`) to at most one hour. JMeter requires whole seconds and Gatling requires whole milliseconds. Partitioned runs cannot use a ramp.

**Local HTTP hooks.** A frozen native HTTP control plan can call reviewed code at these events.

| Place `hooks` on | Available events |
| --- | --- |
| The project | `beforeRun`, `afterRun`, `beforeWorker`, `afterWorker`, `onFailure`, `onCancel`, `teardown` |
| A live AI control | `before`, `after`, `onFailure`, `onCancel`, `teardown` |

Each event takes a list of calls with `call: namespace.method` and optional `with` arguments. Declare the referenced namespace as a reviewed local module or a `node` command with explicit `args: ["-e", "…"]` implementing the [tool protocol](../guides/project-tools.md#extend-the-test). You can use literal data, `${run.id}`, `${hook.scope}` and `${hook.event}` in arguments. On a control visit you can also use `${user.id}` and `${iteration.id}`. MCP, hook result `save`, loop-item hooks and hooks on ordinary steps are unavailable here. Add `--trust-tools` (alias `-trust-tools`) to the frozen local run or `runtime serve`, alongside `--allow-generated`, after reviewing the code. Managed and free runs exclude these hooks.

| Target | Journey selection | Limits for AI controls |
| --- | --- | --- |
| JMeter | `executor: http`, `driver: jmeter` | Install Java and JMeter. Use literal requests. |
| k6 HTTP | `executor: http`, `driver: k6` | Use the HTTP binary and response evidence. |
| Gatling | `executor: http`, `driver: gatling` | Prepare the Java project and dependencies before launch. |
| Locust | `executor: http`, `driver: locust` | Use a Python environment with Locust installed. |
| Playwright | `executor: browser`, `driver: playwright` | Start with `go` on a reviewed origin. Use one top-level page in Chrome (default) or the selected Chromium installation. |
| Selenium | `executor: browser`, `driver: selenium` | Install Chrome (default) or the selected Chromium build and a matching ChromeDriver. Return to the top-level page before asking a question. |
| k6 browser | `executor: browser`, `driver: k6-browser` | Requires the k6 browser module and Chrome (default) or the selected Chromium installation. Use a single page with literal navigation and clicks. Tab or frame switches and nonempty sensitive bindings are rejected. |

For a local k6 HTTP example, copy [branch.yaml](../../examples/ai/flow-control/branch.yaml) to `journey.yaml` in a fresh directory. Add `driver: k6` beside `executor: http`. Start the [loopback shop](../../examples/ai/flow-control/README.md) in another terminal. Plan the journey and write its lock, then export into a new directory.

<!-- file: journey.yaml -->
```yaml
# branch.yaml with "driver: k6" added.
version: 1
execution: [{executor: http, driver: k6, scenario: shop}]
scenarios:
  shop:
    steps:
      - request: {url: 'http://127.0.0.1:41421/orders/17/status', status: 200}
      - if: 'Is the order confirmed?'
        mode: runtime
        then: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/receipt', status: 204}}]
        else: [{request: {method: POST, url: 'http://127.0.0.1:41421/orders/17/notify', status: 204}}]
```

```sh
miniperf plan journey.yaml --explain
miniperf compile journey.yaml
miniperf compile --frozen journey.yaml --executor k6 --output scripts
```

For browser exports, keep the same MiniPerf installation and driver modules. The script refers to their installed paths. With `--json`, the browser compiler reports `requests: null` because the page determines which requests run. The source map pins the bundle and plugin revisions and the `aiControlV1` capability.

Review both branches, their target and the generated files before consenting. The following command **runs the export once** and sends response evidence to the deterministic fixture. The local host checks the frozen project, plugin revision, source map and executable files before starting. It runs from the verified original source, lock and module snapshot. Edit the source and compile a new export for any change. Edited or extra export files fail verification. The host supplies temporary credentials outside the script and closes on exit or cancellation. The run has a ten-minute deadline.

```sh
miniperf runtime serve --frozen journey.yaml --export scripts --allow-generated \
  --runtime-provider local --runtime-model fixture --runtime-endpoint http://127.0.0.1:41421/v1
```

Expect one completed iteration and a single notification on a fresh shop. Check the [receipts](results.md#inspect-ai-decisions) and effects before retrying any interrupted launch. To launch the reviewed journey directly, use `miniperf run journey.yaml --executor k6 --frozen --allow-generated` with the same explicit provider options. This starts another test. Its decision limit comes from [the reviewed peak demand](journey.md#review-demand-and-permission). The `--runtime-budget` option applies only to driverless native HTTP assertions. Stop the shop with Ctrl+C after your last run.

For any [AI flow control](journey.md#ai-flow-control) journey, `miniperf run journey.yaml --frozen --strict-replay` refuses live questions before traffic. Use `--strict-replay` or `-strict-replay` with a frozen journey when inference is forbidden.

For a compiled decision with strict replay, follow the [compiled order example](../../examples/ai/flow-control/compiled-branch.yaml) and its [setup and replay instructions](../../examples/ai/flow-control/README.md#compile-the-decision-once).

## Choose a YAML format

| If your test contains | Use | Keep out of this format |
| --- | --- | --- |
| `scenarios.<name>.steps` with actions like `request` or `assertText` | [Journey YAML for the Books API](journey.md#smallest-useful-api-journey) | Classic settings such as `settings.defaultExecutor` and `modules.jmeter`. |
| An executor in `execution` that runs a script or a request list | [Workload YAML for JMeter](workload.md#smallest-useful-workload) | Journey actions inside a workload HTTP request. Keep the external engine's script in its own language. |

Use [native transaction budgets](journey.md#check-a-latency-budget-after-warm-up) to exclude warm-up and check the final sample count on one worker. A repeated block of explicit transactions now has the same transaction count as its expanded form when every repeat is a positive integer literal.

Both formats can have an `execution` list. A Journey schedule selects `journey`, `http` or `browser`. A Workload can select a [registered executor](../../docs/executors.md). Check one project at a time with `miniperf plan books.yaml` for the journey or `miniperf -lint catalog.yaml` for the workload.

## Workload options

<!-- file: examples/engines/load-lab/k6.yaml -->
```yaml
# Drive a k6 script with YAML load settings
# The loadSource field gives YAML control of concurrency and iterations. One user
# makes two passes through k6.js. The script indexes items.csv with the current
# iteration number and checks the response body.
execution:
  - executor: k6
    scenario: books
    loadSource: yaml  # MiniPerf passes the load settings to the script.
    concurrency: 1
    iterations: 2     # One reader makes two lookups.
    # Timed alternative: remove iterations, set concurrency to 4 and uncomment both lines.
    # holdFor: 6s     # Total time, including the ramp.
    # rampUp: 2s      # Four seconds remain at the target load.
    files: [items.csv]  # Include the CSV when packaging this script.
scenarios:
  books:
    script: k6.js     # The script reads items.csv beside it.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf --help
miniperf -lint examples/engines/load-lab/k6.yaml
miniperf --install-tools -o modules.install-checker.include=k6
```

To run the [Books k6 HTTP example](../../examples/engines/load-lab/README.md#k6-http), start `node server.mjs` from `examples/engines/load-lab` in another terminal. Wait for `Books ready`, then run these commands from the same directory with a fresh `k6-out` path.

```sh
miniperf -n -o settings.artifactsDir=k6-out k6.yaml
miniperf inspect k6-out --plain
```

Look for two transactions with zero known failures and both book names in the server log. Stop the Books server with Ctrl+C.

| Long option | Short | Effect |
| --- | --- | --- |
| `--help` | `-h` | List commands and exit. |
| `--version` | | Print the installed version. |
| `--log PATH` | `-l` | Set the log file location. |
| `--option PATH=VALUE` | `-o` | Override one configuration value. Repeat in order. |
| `--quiet` | `-q` | Show only warnings and errors. |
| `--verbose` | `-v` | Enable detailed messages. |
| `--no-system-configs` | `-n` | Skip system, bundled and user defaults. Supply the configuration your workload needs. |
| `--allow-monitor KIND` | | Authorize one trusted monitor kind for a workload. Repeat for additional kinds. |
| `--exclude-failed-transactions` | | Set the console filter to passed without changing the saved verdict. |
| `--allow-unsigned-plugin` | | Opt in to running trusted local unsigned code. Review [plugin trust](operator.md#plugin-trust) first. Use the double dash. |
| `--` | | Treat remaining workload arguments as filenames. |

## Inspect options

- `miniperf inspect` without `DIR` opens the local run with saved results that ended last from the current folder (`.miniperf/last-run`). It exits 2 when there is none.
- `miniperf inspect DIR --plain` prints text with failed steps and criteria. Redirected output without `--plain` is JSON.
- `miniperf inspect --compare` shows count, failure rate, average, p50, p95 and p99 per label against the run before. `--compare DIR` names the other run. The exit code does not change.
- `miniperf inspect --html report.html` writes one offline page with no scripts. Add `--force` to replace the file.
- Use one of `--compare` and `--html` at a time. Both are described in [why did my run fail](https://miniperf.io/library/docs-result-diagnosis.html#why-did-my-run-fail).

`miniperf check` exits 1 for any error, including a lint error in a workload file, and 0 when a file has warnings only. A problem inside a flow names the flow file and line.

## Write parts of a project from words

`miniperf project write` turns a sentence into requests, load or failure criteria. It needs an [AI provider](../guides/choose-provider.md): the one saved with `miniperf ai use`, or an installed agent. It sends no request of your test. Start with your file:

<!-- file: test.yaml -->
```yaml
version: 1
baseURL: https://shop.example.com
execution:
  - {scenario: main, executor: http, iterations: 1}
scenarios:
  main:
    steps:
      - request: /products
```

```sh
miniperf project write "POST /orders with name Mug as JSON and expect 201" --into test.yaml
miniperf project write "50 users for 5 minutes, ramp up 30 seconds" --kind load --into test.yaml
miniperf project write "stop when p95 is over 800 ms for 30 seconds" --kind criteria --into test.yaml
```

With `--into`, the command prints the changed lines and writes the file. Comments stay, though spacing can change. Without `--into`, it prints the YAML of the change and writes nothing. `--kind` is `requests` (the default), `load` or `criteria`.

The provider receives your words and the part of the file that they can change. Values that can be private are replaced by marks such as `[unchanged-1]` first: under names such as `password`, `token`, `key` or `code`, also inside an address or a text body, in all headers except common ones such as `Accept`, long keys and random ids, and what a step types. A private value under a name that does not tell is not recognised, so keep it in a secret. Words that hold a secret value are refused: store it with `miniperf secret set NAME` and write `${secret.NAME}`.

MiniPerf takes an answer only when the changed file passes the same checks as `miniperf check`. It asks once more after a refused answer, then fails without writing. Words that are no part of a test, such as a location, are listed after `Not written:`. The exit code is 1 when nothing can be written.

A new file from `--into` can only hold requests with full addresses, because it has no `baseURL`. Load and criteria change the first `execution` row, and requests change the scenario of that row.

Over [MCP](../guides/mcp.md), `project_write_preview` shows the same change without writing it.

A program that calls `fromWords` from `@maxoperf/miniperf` can pass `names: {secrets: ['SHOP_TOKEN'], config: ['apiHost']}`, the secrets and config values that it has. The provider learns that they are written `${secret.SHOP_TOKEN}` and `${config.apiHost}`. It receives the names and never a value. A name holds letters, digits and `_`.

The result also says what the words ask beyond the piece of the file, in any language: `noRampUp: true` for a load without a ramp up, and `onlyAtEnd: true` for criteria that are judged only at the end of the run. It does not change the file for them, so a ramp up that the file already has stays.

## Additional command options

| Operation | Options | Usage and limits |
| --- | --- | --- |
| `browser list` | | List local browsers and installation status. |
| `browser sessions PROVIDER ACTION [SESSION]` | | Use `fleet` or `third-party`. Choose `list`, or supply a session ID for `inspect`, `pause`, `takeover`, `resume` or `close`. |
| `browser install NAME` | | Download a Playwright build for `chromium`, `firefox` or `webkit`. |
| `watch check FILE` | `--json` | Repeat validation on save. This is the default watch action. The file defaults to `miniperf.yaml`. |
| `monitor replay FILE` | `--timeline` | Print breaches as text. The default is JSON. |
| `monitor sources` | `--plugin PACKAGE` | List sources. Repeat for additional trusted plugins. |
| `secret list` | | List locally stored secret names. |
| `secret rm NAME` | | Remove a stored secret. Verify its name with `secret list` first. |
| `secret set NAME` | `--for FILE`, `--any-project` | Use `--for FILE` for each trusted project file. Setting a name replaces its value and access list. Without either flag, MiniPerf allows `miniperf.yaml` in the current directory if present. If that file is missing, every project gets access. `--any-project` grants access to all projects even with `--for`. Use double dashes. |
| `run JOURNEY` | `--step-events FILE` | Write one JSON line when a step starts, passes, fails or is skipped, with its user, iteration, transaction and label. A second run starts the file again. |
| `run JOURNEY` | `--platform-run` | For a run that a platform started, with `MAXOPERF_RUN_ID`, `MAXOPERF_RUNNER_ID` and `MAXOPERF_SCENARIO_MANIFEST` set. It allows secrets, config values, tunnels and error bodies without a review. Not with `--frozen`. |
| `import FILE` | `--format NAME`, `--format-version N` | The [reader name](../../docs/import-formats.md) is required. Specify its version if needed. |
| `import FILE` | `--output DIR`, `--report FILE`, `--plain`, `--json` | Results default to a fresh directory under `.miniperf/imports/`. Optionally write a new report file. Use one output style. |
| `lsp` | `--stdio` | Connect an [editor](../../docs/editor.md) over standard input and output. |

## Write and run plugins

Create a one-file plugin with `miniperf sdk scaffold FILE.ts --kind KIND` and test it with `miniperf sdk check FILE.ts`. The check runs the plugin code. See [Engine plugins](../guides/engine-plugins.md).

| Option | Effect |
| --- | --- |
| `--kind KIND` | With `sdk scaffold`, write one project file with an engine part. Choose `scheduler`, `transport`, `request-hook`, `step`, `extractor`, `check`, `data-source` or `output`. Never overwrites a file. |
| `--plugin NAME` | With `run`, add an installed package or a project file for this run. Repeat for more. |
| `--trust-tools` | With `run`, allow the project's plugin files and packages, tools and hooks to execute. |

## Cores

| Option | Effect |
| --- | --- |
| `--cores N\|auto` | With `run` on a local HTTP journey, run the users on `N` worker threads, 1 to 64. The default is `auto`; `runJourney` defaults to 1. `--json` reports `cores`, and `coresReason` when something in the journey keeps `auto` at one. An unusable number fails before traffic. See [Run on several cores](../guides/pace-users.md#run-on-several-cores). |
| `--step-events FILE` | With `run` on a local steps test, write one JSON line to `FILE` when a step starts, passes, fails or is skipped, and start the file again at each run. A line holds `v`, `ts` (epoch milliseconds), `user` (`w<core>-u<number>`), `iteration`, `transaction`, `step` (the step `id`, else its position), `label`, `state`, and for `passed` and `failed` also `elapsedMs`. A failed step adds `message`, for example `Status 200, expected 201`. A `go` step adds `url`, its address with the variables filled in and without a user name and password. Declared and hidden secrets are masked in messages and addresses; messages hold no typed value or response body. Without the option nothing is written. |

```sh
miniperf run journey.yaml --cores 4
```

## Usage data

When a command ends, MiniPerf sends one anonymous message with the command, the engines, a range of users and the result. It never contains file names, addresses, prompts or error text. `MINIPERF_TELEMETRY=0`, `DO_NOT_TRACK=1` or `telemetry: false` (`off`, `no` and `0` work too) in `~/.miniperf-rc` turns it off, and `MINIPERF_TELEMETRY=debug` shows the message without sending it. `--help`, `--version`, a source checkout and `MINIPERF_DISABLE_DOWNLOADS` send nothing. Where another page calls a command offline, it means that the command sends no test traffic. Read [Usage data](../../docs/telemetry.md) for every field and every case.

```sh
MINIPERF_TELEMETRY=debug miniperf doctor
```

## Logging

The CLI writes `miniperf.log` in the run's artifact directory. Use `-l PATH` to choose where early messages go. Once configuration succeeds, a newly created early file moves into the run directory and logging continues there. An existing explicit file stays in place and the run gets a redacted copy. With an occupied destination, the run uses `miniperf-1.log`, then the next available number. An explicit path that is already the final file opens for append when its contents need no redaction. If configuration fails before handoff, the CLI reports the surviving log path at INFO level. Use `--log ''` for console-only output.

## Authorize monitoring

Inspect every source and included file before granting access. A grant covers **all entries of that kind** in the workload. It belongs to the invocation. A workload cannot grant itself access by setting a YAML field.

- Journey runs accept the same flag. See [journey monitors](../guides/monitor-criteria.md#check-a-queue-from-a-journey).
- Use `--allow-monitor command` for local diagnostics and `--allow-monitor ssh` for remote ones. Each needs its own grant.
- For a query that references credentials such as `tokenEnv` or `queryKeyEnv`, authorize the source kind. The YAML key `newRelic` uses the CLI name `new-relic`. Grant a custom collector by its registered name.
- An unauthenticated loopback query needs no grant. Review endpoints and query text even when no credentials are required.

For example, after preparing the [queue lag workload](../guides/monitor-criteria.md#fail-a-run-when-queue-lag-exceeds-one-second), run one boundary check. This executes the included local diagnostic and writes a new artifacts directory. The one-dash spelling `-allow-monitor` has the same effect as `--allow-monitor`.

<!-- file: run.yaml -->
```yaml
includedConfigs: [queue.yaml]  # The monitor from the guide.
settings:
  env:
    LAG_MS: '$QUEUE_LAG_MS'
execution:
  - executor: external-results-loader
    dataFile: input.jtl
```

```sh
QUEUE_LAG_MS=1000 miniperf -n -allow-monitor command -o settings.artifactsDir=check run.yaml
```

With a strict `above: 1s` check, 1,000 ms passes. A breach or unavailable required observation under the default failure policy returns exit 3. If authorization is missing, review the [monitor settings](modules.md#monitoring-sources) before trying again. Never pass secret values in options or query expressions.

## Built-in aliases

Select a preset with either dash count. For example, `-install-tools` and `--install-tools` perform the same check. Leave out `-n` when you need the built-in presets. Reserve full option names for MiniPerf. With a workload file, use either `-smoke` or `--smoke` for a project alias. Avoid names that collide with built-in options and their abbreviations.

| Alias | Setting |
| --- | --- |
| `-install-tools` | Check selected prerequisites and exit before starting workload or shell services. Tool downloads and plugin installers can run. |
| `-install-tools LIST --tools-dir DIR` | Install the engines in `LIST` (`k6,jmeter@5.5,locust`) from pinned files into `DIR`. Each engine lands in `DIR/<engine>/<version>`, and `DIR/tools.json` lists every file with its checksum. Without `--tools-dir`, `LIST` is read as a config file as before. |
| `-local` | Choose local provisioning. |
| `-cloud` | Choose the workload cloud provisioner. The separate `miniperf cloud` subcommands manage MaxoPerf exchange and launch. |
| `-locations` | Ask the cloud provisioner to list eligible locations. |
| `-detach` | Request detached cloud execution. |
| `-func` | Select functional consolidation and disable console reporting. |
| `-gui` | Set the JMeter GUI option. |
| `-sequential` | Request sequential local execution. |
| `-report` | Upload results to MaxoPerf with the `maxoperf` reporter. |
| `-public` | Set the public report option. Review visibility before use. |
| `-lint` | Check configuration and exit. Warnings can fail this check. |
| `-nolint` | Set the compatibility disable field. The current linter still runs. |

A preset supplies configuration. Support for the selected setting depends on the executor or provider.

## Spell long options either way

`miniperf -install-tools prewarm.yaml` and `miniperf --install-tools prewarm.yaml` select the same built-in alias. The rule covers all built-in aliases and full long option names. For example, `miniperf plan project.yaml -explain` also accepts `--explain`. Keep short flags such as `-n` and `-o` unchanged. The standalone `--` separator ends option parsing where supported. Arguments after a plugin command ID follow the plugin's own syntax.
