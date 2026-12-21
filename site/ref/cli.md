# MiniPerf CLI options and aliases

Use `npx @maxoperf/miniperf --help` for one command or `npm install -g @maxoperf/miniperf` to install the executable used below. Check `miniperf --version` before using one-dash long options, available from 0.1.1 for commands using the shared parser. Use double dashes for `browser serve`, `secret` and the unsigned plugin override.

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
| Read results | `inspect DIR` |
| List result readers | `inspect --formats --plain` for a terminal or `inspect --formats --json` for scripts |
| Integrate agents | `assistant`, `assistant hosted`, `mcp` |
| Extend MiniPerf | `sdk scaffold`, `sdk check`, `tool` |

For `cloud register`, choose `--region REGION --workers N` for one managed region or `--regions JSON` or `--regions @regions.json` for [ordered AWS placements](../guides/cloud-scale.md#upload-and-register-without-sending-traffic) on a version 2 load plan. Registration only saves a test with `--apply`. Review the exact load with `cloud run` before authorizing a launch.

### Project and session commands

| Command | Purpose |
| --- | --- |
| `miniperf monitor` | Replay recorded monitor checks with `monitor replay`. |
| `miniperf bench` | Run the repository benchmark corpus with `bench run` or diff two summaries with `bench compare`. Checkout only; see [bench](../../docs/bench.md). |
| `miniperf sdk` | Create a plugin package from the SDK template. |
| `miniperf cloud` | Exchange projects and results with MaxoPerf, review a managed run or authorize a launch. |
| `miniperf project` | Inspect, validate, freeze and pack a project. |
| `miniperf doctor` | Check the environment before a run. |
| `miniperf ai` | Discover, probe and choose AI providers. |
| `miniperf tool` | Run a command contributed by a plugin. |
| `miniperf plugin` | Find, install, update and remove signed plugins from the [registry](#plugin-registry-commands). |
| `miniperf judge` | Score a labelled corpus of responses with the judge and report where it disagrees. |
| `miniperf inspect` | Read saved results and evidence. |
| `miniperf assistant` | Explain saved results locally or with an installed agent. |
| `miniperf mcp` | Serve the MCP tools over standard input and output. |
| `miniperf plan` | Show what a project would do without sending requests. |
| `miniperf compile` | Write the reviewed lock for AI steps. |
| `miniperf run` | Run a journey or a workload. |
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
| `plugin verify PATH` | Check a package folder's signature and manifest without running its code. |
| `plugin install NAME[@VERSION] [--yes] [--file PATH]` | Preview the package, publisher and capabilities, then install it. Without `--yes` nothing is installed. `--file` installs a local tarball. |
| `plugin update [NAME] [--yes]` | Move to the latest compatible version. A new capability needs `--yes`. |
| `plugin remove NAME` | Uninstall a plugin. |

`MINIPERF_PLUGIN_REGISTRY_URL` replaces the default registry index URL. Unsigned packages never install. See [Find and install a published plugin](../guides/extending.md#find-and-install-a-published-plugin).

## Choose a YAML format

| If your test contains | Use | Keep out of this format |
| --- | --- | --- |
| `scenarios.<name>.steps` with actions like `request` or `assertText` | [Journey YAML for the Books API](journey.md#smallest-useful-api-journey) | Classic settings such as `settings.defaultExecutor` and `modules.jmeter`. |
| An executor in `execution` that runs a script or a request list | [Workload YAML for JMeter](workload.md#smallest-useful-workload) | Journey actions inside a workload HTTP request. Keep the external engine's script in its own language. |

Use [native transaction budgets](journey.md#check-a-latency-budget-after-warm-up) to exclude warm-up and check the final sample count on one worker. A repeated block of explicit transactions now has the same transaction count as its expanded form when every repeat is a positive integer literal.

Both formats can have an `execution` list. A Journey schedule selects `journey`, `http` or `browser`. A Workload can select a [registered executor](../../docs/executors.md). Check one project at a time with `miniperf plan books.yaml` for the journey or `miniperf -lint catalog.yaml` for the workload.

## Workload options

```sh
miniperf --help
miniperf -lint examples/engines/load-lab/k6.yaml
miniperf --install-tools -o modules.install-checker.include=k6
```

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

## Additional command options

| Operation | Options | Usage and limits |
| --- | --- | --- |
| `browser list` | | List local browsers and installation status. |
| `browser sessions PROVIDER ACTION [SESSION]` | | Development build. Use `fleet` or `third-party`. Choose `list`, or supply a session ID for `inspect`, `pause`, `takeover`, `resume` or `close`. |
| `browser install NAME` | | Download a Playwright build for `chromium`, `firefox` or `webkit`. |
| `watch check FILE` | `--json` | Repeat validation on save. This is the default watch action. The file defaults to `miniperf.yaml`. |
| `monitor replay FILE` | `--timeline` | Print breaches as text. The default is JSON. |
| `monitor sources` | `--plugin PACKAGE` | List sources. Repeat for additional trusted plugins. |
| `secret list` | | List locally stored secret names in MiniPerf 0.1.1 or later. |
| `secret rm NAME` | | Remove a stored secret in MiniPerf 0.1.1 or later. Verify its name with `secret list` first. |
| `secret set NAME` | `--for FILE`, `--any-project` | Requires MiniPerf 0.1.1 or later. Use `--for FILE` for each trusted project file. Setting a name replaces its value and access list. Without either flag, MiniPerf allows `miniperf.yaml` in the current directory if present. If that file is missing, every project gets access. `--any-project` grants access to all projects even with `--for`. Use double dashes. |
| `import FILE` | `--format NAME`, `--format-version N` | The [reader name](../../docs/import-formats.md) is required. Specify its version if needed. |
| `import FILE` | `--output DIR`, `--report FILE`, `--plain`, `--json` | Results default to a fresh directory under `.miniperf/imports/`. Optionally write a new report file. Use one output style. |
| `lsp` | `--stdio` | Connect an [editor](../../docs/editor.md) over standard input and output. |

## Logging

The CLI writes `miniperf.log` in the run's artifact directory. Use `-l PATH` to choose where early messages go. Once configuration succeeds, a newly created early file moves into the run directory and logging continues there. An existing explicit file stays in place and the run gets a redacted copy. With an occupied destination, the run uses `miniperf-1.log`, then the next available number. An explicit path that is already the final file opens for append when its contents need no redaction. If configuration fails before handoff, the CLI reports the surviving log path at INFO level. Use `--log ''` for console-only output.

## Authorize monitoring

Inspect every source and included file before granting access. A grant covers **all entries of that kind** in the workload. It belongs to the invocation. A workload cannot grant itself access by setting a YAML field.

- Journey runs accept the same flag. See [journey monitors](../guides/monitoring.md#check-a-queue-from-a-journey).
- Use `--allow-monitor command` for local diagnostics and `--allow-monitor ssh` for remote ones. Each needs its own grant.
- For a query that references credentials such as `tokenEnv` or `queryKeyEnv`, authorize the source kind. The YAML key `newRelic` uses the CLI name `new-relic`. Grant a custom collector by its registered name.
- An unauthenticated loopback query needs no grant. Review endpoints and query text even when no credentials are required.

For example, after preparing the [queue lag workload](../guides/monitoring.md#fail-a-run-when-queue-lag-exceeds-one-second), run one boundary check. This executes the included local diagnostic and writes a new artifacts directory. The one-dash spelling `-allow-monitor` has the same effect as `--allow-monitor`.

```sh
QUEUE_LAG_MS=1000 miniperf -n -allow-monitor command -o settings.artifactsDir=check run.yaml
```

With a strict `above: 1s` check, 1,000 ms passes. A breach or unavailable required observation under the default failure policy returns exit 3. If authorization is missing, review the [monitor settings](modules.md#monitoring-sources) before trying again. Never pass secret values in options or query expressions.

## Built-in aliases

Select a preset with either dash count. For example, `-install-tools` and `--install-tools` perform the same check. Leave out `-n` when you need the built-in presets. Reserve full option names for MiniPerf. With a workload file, use either `-smoke` or `--smoke` for a project alias. Avoid names that collide with built-in options and their abbreviations.

| Alias | Setting |
| --- | --- |
| `-install-tools` | Check selected prerequisites and exit before starting workload or shell services. Tool downloads and plugin installers can run. |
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
