# Compile one API test for four load engines

Plan a two-user test, inspect the files for k6, JMeter, Locust and Gatling, then run k6 against a local bookstore. You’ll see how six successful HTTP requests can still fail a business assertion. Choose your own model or use a local decision fixture for a free, repeatable exercise.

## Describe the response you need

Use Node.js 22.12 or later and npm in a new directory. Install the CLI globally with `npm install -g @maxoperf/miniperf` or replace `miniperf` with `npx @maxoperf/miniperf`. Save this as `api.yaml`.

```yaml
version: 1
execution:
  - executor: http       # The source describes HTTP steps.
    scenario: books
    concurrency: 2       # Each user runs three iterations.
    iterations: 3
scenarios:
  books:
    steps:
      - id: lookup
        request:
          followRedirects: false
          url: 'http://127.0.0.1:8787/?item=atlas'
          status: 200    # Check the direct response before asking AI.
      - id: available
        mode: runtime
        ai: Is this book available for immediate delivery?
```

A runtime assertion reads the preceding response. Append a second `ai` step with a different ID to ask another question about the same body. That doubles the maximum decision count to 12 while the request count stays at six. Use exact comparisons for stable fields. Reserve model calls for cases that need interpretation.

## Check the cost before sending traffic

```sh
miniperf plan api.yaml --executor k6
for engine in k6 jmeter locust gatling; do
  miniperf compile api.yaml --executor "$engine" --output "$engine"
done
```

Planning and export work offline. Each output directory must be new. Use `--json` for automation and inspect `requests`, `runtimeCalls` and `files`. A decision count is an upper bound on calls, not a price estimate. Provider latency slows down a user’s next iteration.

| Target | Entry point | Runtime companion | Where to run |
| --- | --- | --- | --- |
| k6 | `main.js` | `runtime.js` | Run `k6 run main.js` in the output directory. |
| JMeter | `main.jmx` | `runtime.groovy` | In that directory use `jmeter -n -t main.jmx -l results.jtl` with Java 11+. Check failed samples in the JTL even if the process exits zero. |
| Locust | `locustfile.py` and `requests.json` | `miniperf_runtime.py` | Use `locust -f locustfile.py --headless --only-summary` locally. |
| Gatling | `MiniPerfSimulation.java` | `MiniPerfRuntime.java` | Copy both files into your Gatling project's test source directory and run the simulation there. |

**Start the bridge first** when launching a native script directly with a runtime companion. The MiniPerf CLI handles this for you with `run --executor`. The engine's process needs the two temporary environment values from the host below. Never paste them into the script. Keep the generated schedule intact. To run without a bridge, remove the entire AI step and compile again to a fresh directory. Only the HTTP status check remains.

## Run directly with your own model

If you already have k6 and a local Chat Completions server, the CLI can host the bridge. Start the example bookstore in a separate terminal with this command. Stop it with Ctrl+C before starting the SDK exercise.

```sh
node --input-type=module <<'JS'
import {createServer} from 'node:http';
createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({state: 'ships today'}));
}).listen(8787, '127.0.0.1');
JS
```

Check the server URL and model first. This command authorizes up to six decisions and sends response evidence to your configured provider.

```sh
miniperf run api.yaml --executor k6 --allow-generated --runtime-budget 6 \
  --runtime-provider local --runtime-model local --runtime-endpoint http://127.0.0.1:8080/v1
```

The same command works with `jmeter`, `locust` and `gatling` in place of `k6`. Use a POSIX host. For k6, JMeter and Locust, install the executable on your PATH or supply its absolute path through `MINIPERF_K6_PATH`, `MINIPERF_JMETER_PATH` or `MINIPERF_LOCUST_PATH`. Gatling needs a JDK and a prepared offline bundle. Set `MINIPERF_GATLING_PROJECT` to the project containing `mvnw` and `.m2/repository`, or specify `MINIPERF_GATLING_PATH` and `MINIPERF_GATLING_MAVEN_REPOSITORY` as absolute paths. Use `MINIPERF_GATLING_JAVA_HOME` to select the JDK.

Keep `--executor` on both plan and run to select the same engine. A plain journey plan uses the journey runtime, which budgets follow-up decisions. Native exports check direct responses once per assertion. The CLI launches a fresh export and cleans up its temporary files. Export separately to inspect and extend the source.

## Build a custom host or test offline

Install k6 on your path. In the same project, run `npm init -y` and `npm install @maxoperf/miniperf` so your script can import the SDK. Save the following as `check.mjs`. It compiles from the same YAML in memory, writes a fresh copy of the exact scripts it reviewed and removes that copy after the run. The server listens only on loopback.

```js
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {compileNativeApi, startApiRuntimeBridge} from '@maxoperf/miniperf';

const yaml = await readFile('api.yaml', 'utf8');
const {files, steps, summary} = compileNativeApi(yaml, 'k6');
if (summary.runtimeCalls !== 6 || summary.requests !== 6) throw Error('Review the plan');
const state = process.env.STOCK === 'late' ? 'backordered' : 'ships today';
const server = createServer((req, res) => {
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify({state}));
});
const controller = new AbortController();
const provider = {
  async decideApi(instruction, evidence) {
    // Fixture only. A real provider interprets the instruction and evidence.
    const available = JSON.parse(evidence.response.body).state === 'ships today';
    return {schemaVersion: 2, kind: 'assertion', observationId: evidence.observationId,
      outcome: available ? 'pass' : 'fail'};
  }
};
const cwd = await mkdtemp('./check-');
let bridge;
const receipts = [];
try {
  server.listen(8787, '127.0.0.1');
  await once(server, 'listening');
  for (const [name, text] of Object.entries(files)) await writeFile(cwd + '/' + name, text);
  bridge = await startApiRuntimeBridge({
    signal: controller.signal, provider, steps, allowRuntime: true,
    parallelism: 2, maxCalls: 6, maxCallsPerUser: 3, timeoutMs: 5000,
    onReceipt: r => receipts.push(r)
  });
  // Keep the host responsive to bridge requests. Pass only the required environment.
  await promisify(execFile)('k6', ['run', '--quiet', 'main.js'], {
    cwd, timeout: 60000,
    env: {PATH: process.env.PATH, K6_NO_USAGE_REPORT: 'true', ...bridge.environment}
  });
} catch (error) {
  console.error('Check failed', error.code);
  process.exitCode = 1;
} finally {
  controller.abort();
  await bridge?.close();
  server.close();
  await rm(cwd, {recursive: true, force: true});
}
const passed = receipts.filter(r => r.outcome === 'passed').length;
console.log(passed, 'passed out of', receipts.length, 'decisions');
if (passed !== 6) process.exitCode = 1;
```

```sh
node check.mjs
STOCK=late node check.mjs
```

Expect six passes on the first run. The second exits nonzero even though the server still returns HTTP 200. If you see zero decisions, check the k6 installation, port 8787 and the bridge grant. A missing decision cannot certify a successful response.

## Replace the fixture with your model

Import `createJourneyProvider` from the same package and replace the fixture declaration with the following. First confirm that you may disclose the response to this server and that it supports Chat Completions. Keep provider credentials in the host process.

```js
const provider = createJourneyProvider({
  provider: 'local', endpoint: 'http://127.0.0.1:8080/v1',
  model: 'local', signal: controller.signal
});
```

The bridge matches the scenario and step to a reviewed instruction, then records the user, iteration and outcome. The 5-second provider deadline leaves time for the 10-second plugin deadline. A busy bridge rejects excess work. Use a separate budget per worker and keep the total within your approved limit. Exclude k6 samples tagged `miniperf_internal` when measuring application latency.

Native export supports one fixed HTTP scenario, literal URLs, explicit status codes and bodyless GET, POST, PUT or DELETE requests. Redirects are disabled. Keep response bodies to 32 KiB of UTF-8 text or JSON. For JSON extraction and query reuse, see [automatic correlation](#correlation). Use a separate journey for browser actions and flows. Compiling these files does not upload them or start a cloud run.

## Use a plugin in an existing script

You can add a single assertion to a hand-written script. The [public plugin collection](https://github.com/MaxoPerf/load-testing-plugins/tree/7be45f5d45ba6710474cba04d0fa89213f6c2c64) includes the generators, Docker builds and native examples for [k6](https://github.com/MaxoPerf/load-testing-plugins/tree/7be45f5d45ba6710474cba04d0fa89213f6c2c64/k6/ai-runtime), [JMeter](https://github.com/MaxoPerf/load-testing-plugins/tree/7be45f5d45ba6710474cba04d0fa89213f6c2c64/jmeter/ai-runtime), [Locust](https://github.com/MaxoPerf/load-testing-plugins/tree/7be45f5d45ba6710474cba04d0fa89213f6c2c64/locust/ai-runtime) and [Gatling](https://github.com/MaxoPerf/load-testing-plugins/tree/7be45f5d45ba6710474cba04d0fa89213f6c2c64/gatling/ai-runtime). Use the [bridge contract](https://github.com/MaxoPerf/load-testing-plugins/blob/7be45f5d45ba6710474cba04d0fa89213f6c2c64/specs/ai-runtime.md) to supply your own decision host. Keep native failure checks enabled. In particular, never pass `--no-thresholds` to k6.

## Compile an HTTP instruction once

Use this form when you want a provider to turn an explicit request instruction into a reviewable YAML step. Save it as `intent.yaml`. The method, URL and expected status define what the provider may generate. For a known request, writing `request` directly skips the model call.

```yaml
version: 1
execution:
  - executor: http
    scenario: catalog
scenarios:
  catalog:
    steps:
      - ai:
          action: request   # Compile one HTTP request. Never send it during compilation.
          instruction: GET https://example.org/items and expect 200
```

With a local Chat Completions server running, substitute its model and endpoint. The provider receives the instruction, including the URL. Keep credentials and private data out of it. The example address illustrates compilation only.

```sh
miniperf compile intent.yaml --executor k6 --output generated \
  --compile-provider local --compile-model local-model \
  --compile-endpoint http://127.0.0.1:8080/v1
cat generated/reviewed.yaml
miniperf plan generated/reviewed.yaml --executor k6
miniperf compile generated/reviewed.yaml --executor jmeter --output jmeter-reviewed
```

Check the direct URL, method, status and disabled redirects in `reviewed.yaml`. MiniPerf rejects changes to those values. The last two commands work offline. For another engine, change `jmeter` to `locust` or `gatling` and choose a new directory. A runtime assertion still needs a runtime provider at execution time.

## Package a deterministic k6 test

Use the reviewed file above. The portable export puts the load schedule in `load.yaml` and embeds the correlation helper in `main.js` when needed. Keep both files together.

```sh
miniperf compile generated/reviewed.yaml --executor k6 --portable --output load
cat load/load.yaml
cat load/main.js
```

Use a target you control before running `miniperf load/load.yaml`. The shared k6 schedule distributes the total iterations across users on each worker. Individual users can finish different numbers of iterations. This export rejects runtime AI checks. Use the native runtime bridge above for those tests. Creating the files does not upload them or launch a MaxoPerf run.
