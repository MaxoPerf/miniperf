# miniperf

miniperf is a local TypeScript test runner. This development branch includes the YAML configuration compiler, CLI, plugin SDK, lifecycle scheduler, native tool cache and offline schema catalog.

[Choose an executor and check its result format](docs/executors.md)

## Run from source

Use Node.js 22.12 or later and npm.

```sh
npm ci
npm test
node dist/cli.js --help
```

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
node dist/cli.js -lint example.yml
node dist/cli.js example.yml
```

On an interactive terminal, press `f` to change the displayed outcome population and `e` to inspect available failure evidence. In CI, a triggered failure criterion returns exit code 3. See the [result format and worked example](docs/results.md).

To run an external executor, install its npm package in the project containing your configuration and list it in `settings.plugins`. Select the executor using its manifest ID and contribution name, for example `example:local`. An unregistered executor produces an error before execution. The [SDK guide](packages/sdk/README.md) describes how to build a plugin.

`npm test` packs both packages, installs them in a clean consumer project, starts two executions from YAML and verifies the samples and final reporter flush. Native engine coverage is in development. The CLI writes per-second KPI and error records under the configured artifact directory. A threshold can fail the run even when the displayed transaction filter hides the slow or failed sample.

Use `miniperf assistant` for local authoring and results, or launch `miniperf mcp` over stdio from an external coding assistant. The [assistant guide](docs/assistants.md), [terminal guide](docs/terminal.md), [native tool guide](docs/native-tools.md) and [schema catalog](docs/schemas.md) cover the implemented interfaces.

To move a local workload to hosted runners, review its files, load profile and locations before starting the run. [Run on MaxoPerf](docs/maxoperf.md)
