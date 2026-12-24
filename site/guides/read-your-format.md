# Import a format that MiniPerf does not know
<!-- navigation {"group":"extending"} -->

Write a small reader plugin that turns your file into samples. The same plugin can report the failed samples and add checks.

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

## Read your own format with a plugin

An installed [SDK](../../packages/sdk/README.md) plugin can register a reader under `contributions.readers`. Select it with `dataFormat: <plugin id>:<reader id>`.

```js
import {createReadStream} from 'node:fs';
import {createInterface} from 'node:readline';

const csv = {
  create(config) {
    return {
      async check(context) {
        for await (const line of createInterface({input: createReadStream(config['data-file'])})) {
          const [timestamp, label, elapsedMs, outcome] = line.split(',');
          await context.emit({kind: 'observation', timestamp: Number(timestamp), label,
            elapsedMs: Number(elapsedMs), outcome});
        }
        return true;  // The file is finished.
      },
    };
  },
};

export default {
  manifest: {id: 'acme', packageVersion: '1.0.0', sdkVersion: '^0.1.0', configSchema: {type: 'object'},
    hooks: [], sampleKinds: ['observation'], controls: [], capabilities: []},
  contributions: {readers: {csv}},
};
```

```yaml
settings:
  plugins: [acme-reader]
execution:
  - executor: external-results-loader
    dataFormat: acme:csv
    dataFile: results.csv
```

`create` receives the absolute `data-file` path plus any settings under `modules.acme:csv`. Await each `emit` so that a large file stays in bounded memory. Each event needs `kind: 'observation'`, an epoch `timestamp` in milliseconds, a `label`, `elapsedMs` or `null`, and an `outcome` of `passed`, `failed_assertion` or `failed_error_code`. Optional fields are `sampleKind`, `bytes`, `latencyMs`, `connectMs`, `concurrency`, `responseCode` and `error`. MiniPerf assigns the scenario and executor, redacts text and drops other fields. An invalid event, or a reader that emits nothing, fails the run. Events published before the failure remain in its results. A plugin runs with your permissions, so install only code you trust.

Check the reader against a sample file before you run it:

```sh
miniperf sdk check ./index.js --check-reader acme:csv --data-file results.csv
```

The check runs the reader to the end and fails if it emits an invalid event, more than 8 events without awaiting them, or nothing at all.
