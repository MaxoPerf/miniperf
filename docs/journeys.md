# Run a native journey

Use the development CLI with Node.js 22.12 or later and installed Google Chrome. The [library project](../examples/journey/miniperf.yaml) exercises one HTTP request, a reusable flow, a local function and a browser session. Its explicit instruction compiles without a model, API key or account.

From a source checkout, install dependencies and build once with `npm ci` and `npm run build`. Start the fixture in a terminal.

```sh
node examples/journey/server.mjs
```

Open another terminal at the repository root.

```sh
cd examples/journey
node ../../dist/cli.js plan
node ../../dist/cli.js compile
node ../../dist/cli.js run --frozen --trust-tools --json
```

Stop the fixture with Ctrl+C. The run prints a JSON summary with one completed iteration and the directory containing the measured LDJSON samples. Remove `--json` to see individual outcomes. For a different project, give the YAML file as the first argument after the command.

## What happened

1. The loader expanded [lookup.yaml](../examples/journey/lookup.yaml) inside the Reserve transaction. The request extracts the first book ID into the current user's iteration.
2. The [catalog function](../examples/journey/catalog.mjs) receives that ID and the configured origin. Its return value becomes the variable `url`. Only enable `--trust-tools` for projects whose executable tools, MCP servers and browser settings you trust. Local modules run with the privileges of the CLI process.
3. The browser opened the returned address. The fixture requires an X-Reader header on both the API and browser requests. Browser overrides apply to the first navigated origin.
4. The compiler translated `"Click CSS #reserve"` into a click in `miniperf.lock.yaml`. Quote instructions with a space before a hash sign so YAML preserves the selector.
5. The final assertion checked the live DOM. Change the expected text and recompile to observe a failure. Running a changed AI journey against its old lock with `--frozen` rejects the stale plan.

## Agent workflow

Use `plan --json` to inspect counts without starting a browser. Compile in the project directory and review the resolved actions and lock diff before running. For ambiguous text, select a provider explicitly. For example, with a compatible inference server already running locally, provide its actual model name in place of MODEL.

```sh
node ../../dist/cli.js compile --provider local --endpoint http://127.0.0.1:8080/v1 --model MODEL
```

A schema-valid model reply can contain extra actions. Review each target and effect. The CLI requires frozen replay for provider-generated actions unless you explicitly opt into immediate execution with `--allow-generated`. Runtime AI steps still require a provider at execution time and send browser evidence. Supply only the required environment bindings with repeated `--secret NAME` and `--env NAME`. Use `--api-key-env NAME` for a provider credential.

This development path supports local, finite iteration plans. Distributed control, automatic live-page compilation, hosted guest inference, and managed project synchronization still require separate qualification. The existing config-file CLI remains available for external script workloads.
