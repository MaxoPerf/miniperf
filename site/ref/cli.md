# MiniPerf CLI options and aliases

Use `npx @maxoperf/miniperf --help` for one command or `npm install -g @maxoperf/miniperf` to install the executable used below. Check `miniperf --version` before using both long option spellings, available from 0.1.1.

## Choose a command

| Task | Entry point |
| --- | --- |
| Start a project or record a session | `init`, `record` |
| Verify the environment | `doctor`, `ai discover`, `ai probe` |
| Plan, compile and run steps | `plan`, `compile`, `run` or the journey filename |
| Run a workload | Supply one or more files, a URL, a script or saved results |
| Review dependencies or export a project | `project` |
| Work with MaxoPerf | `cloud` |
| [Replay monitor checks](ref-modules.html#offline-monitor-replay) | `monitor replay FILE` |
| Check a project with line and column | `check miniperf.yaml --json` |
| Repeat the check or plan after each save | `watch [check\|plan] miniperf.yaml` |
| Move scenario steps into a flow | `flow extract miniperf.yaml --scenario NAME --steps 2-4 --name FLOW` |
| Serve editor completion and navigation | `lsp --stdio` |
| Pause a local run before a step | `run miniperf.yaml --break STEP` |
| Call one declared tool method | `project tools try NAMESPACE.METHOD --args JSON --trust-tools` |
| Declare a tool | `project tools add NAMESPACE --module FILE --function NAME` |
| Read results | `inspect DIR` |
| List result readers | `inspect --formats --plain` for a terminal or `inspect --formats --json` for scripts |
| Integrate agents | `assistant`, `assistant hosted`, `mcp` |
| Extend MiniPerf | `sdk scaffold`, `sdk check`, `tool` |

For `cloud register`, choose `--region REGION --workers N` for one managed region or `--regions JSON` or `--regions @regions.json` for [ordered AWS placements](guide-cloud-scale.html#upload-and-register-without-sending-traffic) on a version 2 load plan. Registration only saves a test with `--apply`. Review the exact load with `cloud run` before authorizing a launch.

### Project and session commands

| Command | Purpose |
| --- | --- |
| `miniperf monitor` | Replay recorded monitor checks with `monitor replay`. |
| `miniperf sdk` | Create a plugin package from the SDK template. |
| `miniperf project` | Inspect, validate, freeze and pack a project. |
| `miniperf doctor` | Check the environment before a run. |
| `miniperf ai` | Discover, probe and choose AI providers. |
| `miniperf tool` | Run a command contributed by a plugin. |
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
| `miniperf record` | Record a browser or API session into a project. |
| `miniperf check` | Report problems with line and column. |
| `miniperf watch` | Repeat the check or plan after each save. |
| `miniperf flow` | Move scenario steps into a shared flow with `flow extract`. |
| `miniperf lsp` | Serve editor completion and navigation. |
| `miniperf import` | Record existing result files and export a report without running load. |
| `miniperf secret` | `set`, `list` or `rm` locally stored secrets. |
| `miniperf browser` | Manage local browser sessions. |
| `miniperf connect` | Expose declared capabilities to a remote agent, deny by default. |

## Workload options

```sh
miniperf --help
miniperf -lint examples/load-lab/k6.yaml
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
| `--` | | Treat remaining workload arguments as filenames. |

## Authorize monitoring

Inspect every source and included file before granting access. A grant covers **all entries of that kind** in the workload. It belongs to the invocation. A workload cannot grant itself access by setting a YAML field.

- Journey runs accept the same flag. See [journey monitors](guide-monitoring.html#check-a-queue-from-a-journey).
- Use `--allow-monitor command` for local diagnostics and `--allow-monitor ssh` for remote ones. Each needs its own grant.
- For a query that references credentials such as `tokenEnv` or `queryKeyEnv`, authorize the source kind. The YAML key `newRelic` uses the CLI name `new-relic`. Grant a custom collector by its registered name.
- An unauthenticated loopback query needs no grant. Review endpoints and query text even when no credentials are required.

For example, after preparing the [queue lag workload](guide-monitoring.html#fail-a-run-when-queue-lag-exceeds-one-second), run one boundary check. This executes the included local diagnostic and writes a new artifacts directory. The one-dash spelling `-allow-monitor` has the same effect as `--allow-monitor`.

```sh
QUEUE_LAG_MS=1000 miniperf -n -allow-monitor command -o settings.artifactsDir=check run.yaml
```

With a strict `above: 1s` check, 1,000 ms passes. A breach or unavailable required observation under the default failure policy returns exit 3. If authorization is missing, review the [monitor settings](ref-modules.html#monitoring-sources) before trying again. Never pass secret values in options or query expressions.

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
