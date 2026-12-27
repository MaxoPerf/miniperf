# Tutorial: build your first plugin

Suppose your checkout test needs to measure how long a local catalog lookup takes. You want one timing per lookup, a configurable number of reads and a clear failure if the book is out of stock. Build an executor that sends each observation to MiniPerf. You can inspect the resulting transactions with the same CLI you use for other workloads. To start from generated code instead, [measure a file read](#measure-a-file-read).

This example reads [two book quantities](../../examples/extensions/extension/plugin/stock.json) from disk. It needs Node.js 22.16 or later (not 23) and npm. No browser, account or running store is required.

## Install the example in a separate project

Unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) and inspect the [package metadata](../../examples/extensions/extension/plugin/package.json) and [plugin code](../../examples/extensions/extension/plugin/index.mjs) first. Both the checker and runner execute local JavaScript with your permissions.

This exercise uses the SDK that is bundled with the current MiniPerf.

In a POSIX shell, copy the example to a new directory. The `--install-links` flag installs a copy of the plugin so the lockfile records its version.

```sh
cp -R examples/extensions/extension stock-lab
cd stock-lab
npm init -y
npm install --ignore-scripts --install-links @maxoperf/miniperf ./plugin
export PATH="$PWD/node_modules/.bin:$PATH"
miniperf --version
```

The scoped package supplies the public SDK import `@maxoperf/miniperf/sdk`. The bundled SDK has its own version, `0.1.0`.

## Connect YAML to the executor

Open [run.yaml](../../examples/extensions/extension/run.yaml). The package name tells MiniPerf what to load. The manifest ID `stock` and the executor key `lookup` select the implementation.

<!-- file: examples/extensions/extension/run.yaml -->
```yaml
# Measure local file reads with a custom executor
# The plugins list names the installed npm package. The executor name combines the
# manifest ID stock with the contribution lookup. The params select atlas and request
# three reads.
settings:
  # Name of the installed npm package.
  plugins: [local-stock-probe]
  artifactsDir: results
execution:
  # Manifest ID and executor ID.
  - executor: stock:lookup
    scenario: books
    params: {sku: atlas, reads: 3}
scenarios:
  books: {requests: []} # Local file reads only.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

The empty request list keeps the work local. MiniPerf passes the execution settings, including `params`, to `create`. The manifest's `configSchema` requires a nonempty SKU and an integer from 1 through 20 for `reads`. Keep your options inside `params` so they have a clear boundary with host fields such as `scenarioId`.

The [implementation](../../examples/extensions/extension/plugin/index.mjs) keeps `completed` inside `create` so parallel instances have separate counters. The central hook measures the file read, JSON parsing and lookup. It stops timing before waiting for the host to accept the sample.

```js
async check({ signal, emit }) {
  const timestamp = Date.now();
  const started = performance.now();
  const units = stock(await catalog(signal), sku);
  const elapsedMs = performance.now() - started;
  await emit({
    kind: 'observation', sampleKind: 'transaction',
    timestamp, timestampMs: timestamp, elapsedMs,
    scenarioId, scenarioRef: scenarioName ?? scenarioId,
    executor: 'stock:lookup', label: 'Read catalog',
    outcome: units > 0 ? 'passed' : 'failed_assertion',
  });
  return ++completed === reads;
}
```

| Hook | What to check in this example |
| --- | --- |
| `prepare` | Read the fixture once and reject an unknown SKU before measuring. This warms the file cache. |
| `startup` | Check cancellation and print the selected SKU. |
| `check` | Await each `emit`. Return `true` after the requested number of observations. |
| `shutdown` | Mark the instance stopped. Release any handles your own executor opens here. |
| `postProcess` | Report the number of completed reads, including partial work. |

## Test the code and the installed package

This example plugin is unsigned. After reviewing the installed copy, use `--allow-unsigned-plugin` only for the commands below in this isolated directory. Without that approval the workload stops before reading the catalog. Keep signature checks enabled for other projects.

Start with a clean output directory. If `results` already exists, preserve it under a new name before each run. Inspecting a folder that contains several runs can fail with `Multiple retained KPI files`.

Run the [Node tests](../../examples/extensions/extension/verify.test.mjs) against the source, then exercise the installed copy. The checker uses the manifest's example configuration and verifies that [invalid.json](../../examples/extensions/extension/invalid.json) with zero reads fails validation.

```sh
node --test verify.test.mjs
miniperf sdk check node_modules/local-stock-probe/index.mjs --invalid invalid.json
miniperf -n --allow-unsigned-plugin run.yaml
miniperf inspect results --filter=passed > summary.json
node -p 'require("./summary.json").summary.outcomes.passed'
```

Expect `checks: 3` and `Conformance passed`. The run prints `Completed 3 of 3 reads`. The last command prints `3`. Redirecting the inspection output creates a JSON summary. To explore the same results interactively, run `miniperf inspect results` and press `q` to exit. A small local read may round to zero milliseconds.

Try changing the parameters without editing the original file.

```sh
sed 's/atlas, reads: 3/primer, reads: 5/' run.yaml > five.yaml
miniperf -n --allow-unsigned-plugin five.yaml
sed 's/reads: 3/reads: 0/' run.yaml > invalid.yaml
miniperf -n --allow-unsigned-plugin invalid.yaml
```

The first run should complete five reads. The second run should exit with code 1 and name `/params/reads`. To test the other error path, replace `atlas` with `unknown`. The configuration is valid, but `prepare` rejects the missing book.

## Develop your own version

After editing `plugin/`, run the Node tests again. To refresh the installed copy, bump the version in both `plugin/package.json` and `manifest.packageVersion`, reinstall with `npm install --ignore-scripts --install-links ./plugin`, and repeat the SDK check. For a fresh TypeScript project, run `miniperf sdk scaffold my-probe --typescript` in a directory where `my-probe` does not exist.

Next, [check the input catalog before a run and use the same package in a journey](services.md).

## Measure a file read

Use Node.js 22.16 or later (not 23), npm and a POSIX shell. The bundled [extension SDK](../../packages/sdk/README.md) needs a current MiniPerf. Check `miniperf --version` after [installing the CLI](installation.md). Use a matching local package for imports.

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
