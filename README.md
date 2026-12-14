# miniperf

miniperf runs performance and functional tests from YAML on your machine. Use the terminal to follow each scenario, compare passed and failed transaction timings, and inspect captured HTTP failures. The CLI writes the same versioned result format across executors.

[Choose between MiniPerf and the MaxoPerf CLI](docs/cli-boundaries.md)

[Run a native HTTP and browser journey](docs/journeys.md)
[Probe Cursor or agy and run a visual assertion](docs/journeys.md#evaluate-a-screenshot-with-cursor-or-agy)
[Find and compile a source revision in MaxoPerf](docs/journeys.md#compile-an-uploaded-source-into-a-separate-copy)
[Register and launch a reviewed revision in MaxoPerf](docs/journeys.md#register-and-launch-a-managed-revision)
[Trace a journey through the compiler and execution engine](docs/journey-internals.md)

[Run generated k6 requests and preview a two-worker split](docs/journeys.md#package-generated-k6-requests)

[Choose an executor and check its result format](docs/executors.md)

[Use the MiniPerf agent skill](agent-skill/SKILL.md) · [Discover local MCP tools](agent-skill/references/tools.md) · [Contribute to MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/CONTRIBUTING.md)

## Install the MiniPerf CLI

Use Node.js 22.12 or later and npm. Install the official scoped package once and use `miniperf` in any project.

```sh
npm install -g @maxoperf/miniperf
miniperf --version
miniperf --help
```

[Prepare tools before running](docs/vegeta.md#prepare-vegeta-without-sending-traffic) with `miniperf --install-tools` and an explicit tool selection.

For one-off use, run `npx @maxoperf/miniperf --help`. The [public package](https://www.npmjs.com/package/@maxoperf/miniperf) includes the runner and SDK. The examples below use the installed command. From 0.1.1, long options and built-in aliases support one or two dashes, including `-install-tools` and `--install-tools`.

### Create an extension

Starting with 0.1.1, the [extension SDK](packages/sdk/README.md) is available through the same command and the `@maxoperf/miniperf/sdk` import. Install the package locally for JavaScript and TypeScript imports.

```sh
miniperf sdk scaffold measured-plugin --typescript
cd measured-plugin
npm install
npm run build
miniperf sdk check dist/index.js
```

### Replay a recorded run offline

The bundled checkout example contains 20 real JMeter samples from a loopback service. Every response was HTTP 200. The last response said `pending`, so its content assertion failed after 186 ms. From the repository root, replay the file into a fresh output directory and inspect the same run twice.

```sh
miniperf -n -o settings.artifacts-dir=./checkout-results examples/checkout/run.yml
miniperf inspect ./checkout-results --plain --filter=passed
miniperf inspect ./checkout-results --plain --filter=failed_assertion
```

The first command returns exit code 3 because the YAML requires zero failures. The two inspections show 19 passed transactions with p95 of 44 ms and one failed assertion with p95 of 186 ms. Open `miniperf inspect ./checkout-results` in a terminal to compare the same populations interactively. [Source JTL](examples/checkout/checkout.jtl) · [Failure criterion](examples/checkout/run.yml)

### Run a live HTTP test

Run an existing local HTTP service with the following `example.yml`. Set the URL to a service you control. The k6 adapter resolves its native executable from the configured tool path or the tool cache.

```yaml
execution:
  - executor: k6
    scenario: checkout
    concurrency: 1
    iterations: 3
scenarios:
  checkout:
    requests:
      - label: health
        url: http://127.0.0.1:8080/health
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```sh
miniperf -lint example.yml
miniperf example.yml
```

On an interactive terminal, press `f` to change the displayed outcome population and `e` to inspect available failure evidence. In CI, a triggered failure criterion returns exit code 3. See the [result format and worked example](docs/results.md).

To run an external executor, install its npm package in the project containing your configuration and list it in `settings.plugins`. Select the executor using its manifest ID and contribution name, for example `example:local`. An unregistered executor produces an error before execution. The [SDK guide](packages/sdk/README.md) describes how to build a plugin.

`npm test` packs both packages, installs them in a clean consumer project, starts two executions from YAML and verifies the samples and final reporter flush. Native engine coverage is in development. The CLI writes per-second KPI and error records under the configured artifact directory. A threshold can fail the run even when the displayed transaction filter hides the slow or failed sample.

The CLI writes `miniperf.log` in the run's artifact directory. Use `-l PATH` to choose where early messages go. Once configuration succeeds, a newly created early file moves into the run directory and logging continues there. An existing explicit file stays in place and the run gets a redacted copy. With an occupied destination, the run uses `miniperf-1.log`, then the next available number. An explicit path that is already the final file opens for append when its contents need no redaction. If configuration fails before handoff, the CLI reports the surviving log path at INFO level. Use `--log ''` for console-only output.

Use `miniperf assistant` for local authoring and results, or launch `miniperf mcp` over stdio from an external coding assistant. The [assistant guide](docs/assistants.md), [terminal guide](docs/terminal.md), [native tool guide](docs/native-tools.md) and [schema catalog](docs/schemas.md) cover the implemented interfaces.

To move a local workload to hosted runners, review its files, load profile and locations before starting the run. [Run on MaxoPerf](docs/maxoperf.md)

### Defaults from an installed package

A package can contribute configuration files by shipping a JSON index at its package root. The host exports the machine filename for package authors. For example, a packaging step can write an index for a bundled YAML file.

```js
import {writeFileSync} from 'node:fs';
import {packageDefaultsIndex} from '@maxoperf/miniperf';

writeFileSync(packageDefaultsIndex, JSON.stringify(['defaults/30-team.yml']));
```

Include the index and its named documents in the published tarball. The CLI reads these files as base configuration without importing the package entrypoint. It searches visible npm installation directories from the current project and the runner, including scoped packages and workspace links. The nearest installation of each package name wins. Members must be regular files within the package. A malformed index is ignored, while a named missing file fails configuration loading.

Base documents merge in filename order. For the same filename, system files precede bundled defaults, followed by installed packages. The personal configuration, authored inputs and command-line overrides apply afterward. Use `--no-system-configs` to skip this discovery.
