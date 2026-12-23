# Compile one API test for four load engines

Plan a two-user test, inspect the files for k6, JMeter, Locust and Gatling, then run k6 against a local bookstore. You’ll see how six successful HTTP requests can still fail a business assertion. Choose your own model or use a local decision fixture for a free, repeatable exercise.

## Describe the response you need

Use Node.js 22.12 or later and npm in a new directory. Install the CLI globally with `npm install -g @maxoperf/miniperf` or replace `miniperf` with `npx @maxoperf/miniperf`. Save this as `api.yaml`.

<!-- file: api.yaml -->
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

## Keep the engine choice in the project

To use the same engine locally and on an eligible MaxoPerf worker, copy `api.yaml` to `books.yaml` and replace only its execution block. Keep the bookstore steps above.

```sh
cp api.yaml books.yaml
```

```yaml
execution:
  - executor: http       # Keep the HTTP step language.
    driver: k6           # Or jmeter, locust or gatling.
    scenario: books
    concurrency: 2
    iterations: 3        # Six requests and up to six AI decisions.
```

Start the bookstore and local model described below and install the chosen engine. Confirm that the first line names the selected engine before allowing generated code to run. In JSON output, check `scenarios[0].driver`.

```sh
miniperf plan books.yaml --explain
miniperf compile books.yaml
miniperf run books.yaml --frozen --allow-generated --runtime-provider local \
  --runtime-model local --runtime-endpoint http://127.0.0.1:8080/v1 --output results
```

The driver runs the HTTP requests. Model calls produce separate AI receipts. They can slow down the next request, but their time and count stay out of request metrics. The local report uses schema v3 and names the driver. To use the accountless service, check `miniperf plan books.yaml --check-free` and review what leaves your machine before replacing the local provider, endpoint and model options with `--runtime-provider maxoperf`.

For a managed run, replace the loopback target with an authorized URL reachable from the worker. Compile again, test that version locally and inspect `miniperf project pack books.yaml --json` before upload. The worker must support the requested driver and have an approved runtime AI binding. A different or missing assignment stops the run before traffic.

Use one HTTP scenario with fixed users and iterations, literal requests, redirects disabled and at least one runtime assertion. Keep users × iterations × assertions at or below 30. To prevent a response cookie from reaching a later request, set `cookies: false` on every request. Partial isolation fails validation. Omit tunnels, hooks and external variables for this assertion example. For a journey that also branches or polls with AI, follow the [reviewed native export workflow](https://miniperf.io/library/ref-cli.html#native-ai-control-exports), including its limits on assertions and its local hook permissions. Omit `driver` to use the built-in HTTP runner, or use the following export workflow on the original `api.yaml` to edit the generated scripts.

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

**Start the bridge first** when launching a native script directly with a runtime companion. The MiniPerf CLI handles this for you with `run --executor`. The engine's process needs the temporary environment values from the host below. Never paste them into the script. Keep the generated schedule intact. To run without a bridge, remove the entire AI step and compile again to a fresh directory. Only the HTTP status check remains.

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

Keep `--executor` on both plan and run to select the same engine. Each HTTP assertion uses at most one decision in both the built-in runner and native engines. The CLI launches a fresh export and cleans up its temporary files. Export separately to inspect and extend the source.

## Run the same YAML without an external engine

Leave the bookstore running. With the local model server above, use the built-in HTTP runner to check the same `api.yaml`. The first two commands work offline. The last sends requests to the bookstore and masked responses to your model.

```sh
miniperf plan api.yaml --explain
miniperf compile api.yaml
miniperf run api.yaml --frozen --runtime-provider local \
  --runtime-model local --runtime-endpoint http://127.0.0.1:8080/v1
```

Look for **six initial decisions and six at peak demand**. The lock pins the steps. Each run checks fresh responses. No browser opens. To use an accountless evaluator instead, run `miniperf plan api.yaml --check-free` first. If capacity and data sharing are acceptable, run `miniperf run api.yaml --frozen --runtime-provider maxoperf`.

Place each assertion directly after the request or another assertion about that response. Keep both in the same loop, branch or transaction. This prevents a check from reading an earlier iteration’s response. HTTP checks accept plain text or JSON. Use a separate browser scenario for screenshots, actions and visual checks.

## Check a response without an account

Use the same bookstore and YAML. With a MaxoPerf API that offers free evaluation, first check whether its daily allowance covers all six calls.

```sh
miniperf plan api.yaml --executor k6 --check-free --json
```

Look for `freeRuntime.code` equal to `available` and `freeRemaining` of at least six; the [allowance rules](choose-provider.md#use-maxoperf-runtime-ai-without-an-account) apply. Review the target and use only public test data. The evaluator receives the instruction, HTTP status and masked response body. Masking cannot guarantee that every sensitive value is removed.

```sh
miniperf run api.yaml --executor k6 --allow-generated \
  --runtime-provider maxoperf --runtime-budget 6
```

Pick the same engine for both commands. An `--executor` plan does not read saved or environment settings: for a self-hosted API, pass `--runtime-endpoint ORIGIN` (or the same `--runtime-provider` profile) to both `plan --check-free` and `run`. The default origin is `https://app.maxoperf.com`. This path needs no API key or workspace. The test runs locally and shares its daily decision allowance with visual checks. A free run can request at most 30 decisions ([budget rule](choose-provider.md#check-http-responses-with-the-same-free-allowance)). For larger loads, select a provider explicitly or use compiled checks.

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
    protocol: 2, // Require a matching attempt ID on every verdict.
    signal: controller.signal, provider, steps, allowRuntime: true,
    schedule: {users: summary.users, iterations: summary.iterations},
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

The CLI and `runNativeApi` select protocol 2 automatically. Each engine sends a unique attempt ID and checks it on the response. A missing, duplicate or mismatched ID stops the sample from passing. If you start the bridge yourself, pass `protocol: 2` and forward `bridge.environment` to the child process. Older scripts use the SDK default of protocol 1. Regenerate those scripts before enabling protocol 2. A running bridge accepts only its selected protocol.

The bridge matches the scenario and step to a reviewed instruction, then records the user, iteration and outcome. The 5-second provider deadline leaves time for the 10-second plugin deadline. A busy bridge rejects excess work. Use a separate budget per worker and keep the total within your approved limit. Exclude k6 samples tagged `miniperf_internal` when measuring application latency.

Native export supports one fixed HTTP scenario, literal URLs, explicit status codes and GET, HEAD, POST, PUT, PATCH or DELETE requests. Redirects are disabled. Keep response bodies to 32 KiB of UTF-8 text or JSON. For public response headers, JSON extraction and same-origin query reuse, see [automatic correlation](correlation.md). Shared flows can combine supported HTTP requests and response assertions. Use a separate journey for browser actions. Compiling these files does not upload them or start a cloud run.

To pace a user, set `think-time` on a request, for example `think-time: 500ms`. A scenario value is the default for its requests, and `think-time: 0` turns it off for one request. The user waits after a request passes, including after the last request of an iteration. A failed request ends the iteration without the wait. Use whole milliseconds up to one hour. Waits count against the run deadline. Portable projects reject think time.

The built-in HTTP journey (`miniperf run` without `--executor`) reads the same keys. A request runs its response assertions before the wait. Request and step timings exclude the wait, while a transaction covers it. Use a literal duration, not a variable.

Native plans do not yet follow redirects, run more than one scenario or execution, or stage their pacing.

## Use a plugin in an existing script

You can add a single assertion to a hand-written script. The [public plugin collection](https://github.com/MaxoPerf/load-testing-plugins/tree/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f) includes the generators, Docker builds and native examples for [k6](https://github.com/MaxoPerf/load-testing-plugins/tree/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f/k6/ai-runtime), [JMeter](https://github.com/MaxoPerf/load-testing-plugins/tree/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f/jmeter/ai-runtime), [Locust](https://github.com/MaxoPerf/load-testing-plugins/tree/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f/locust/ai-runtime) and [Gatling](https://github.com/MaxoPerf/load-testing-plugins/tree/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f/gatling/ai-runtime). Use the [bridge contract](https://github.com/MaxoPerf/load-testing-plugins/blob/cab5e63f9581e0ade2eb6f54e2c1ed8f61f3840f/specs/ai-runtime.md) to supply your own decision host. Keep native failure checks enabled. In particular, never pass `--no-thresholds` to k6.

## Compile an HTTP instruction once

Use this form when you want a provider to turn an explicit request instruction into a reviewable YAML step. Save it as `intent.yaml`. The method, URL and expected status define what the provider may generate. For a known request, writing `request` directly skips the model call.

<!-- file: intent.yaml -->
```yaml
version: 1
execution:
  - executor: http
    scenario: catalog
scenarios:
  catalog:
    steps:
      # The verb, URL and expected status pin the only allowed request.
      - ai: GET https://example.org/items and expect 200
```

First run `miniperf plan intent.yaml --executor k6`. Expect one compile call, one planned HTTP request and zero runtime decisions. Planning contacts neither the model nor the target. Each intent compiles once, even when many users replay the result. For explicit control, the equivalent long form is `ai: {action: request, instruction: GET https://example.org/items and expect 200}`. A question marked `mode: runtime` always stays a response check.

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

## Read a public ID from a response header

For k6, JMeter, Locust and Gatling, both native and portable compilation accept `order: {header: X-Order-Id}` beside JSON paths under `request.extract`. On a later request to the same origin, use `ref: '${order}'` under `request.query`. See the [loopback exercise](correlation.md) for an example that discovers `header:x-order-id` from two visits.

For a 303 response, set `order: {location: orderId}` under `request.extract`. This reads the public, case-sensitive `orderId` query field from one same-origin `Location` without navigating there. Send it to the next request with `ref: '${order}'` under `query`. The [redirect exercise](correlation.md) shows how to compare and approve `location:orderId` before native or portable export.

## Reuse form and plain text fields

Use `order: {form: orderId}` under `request.extract` for an `application/x-www-form-urlencoded` response or `book: {text: sku}` for a `text/plain` response. Both require the matching `Content-Type`. Send the captured strings in a later same-origin `request.query`. The [correlation guide](correlation.md) includes a loopback recorder and approval example for both formats.

## Package a deterministic JMeter test

Choose the output for the program that will read it. Standard native export writes `main.jmx` for direct use with JMeter and adds `correlation.groovy` when needed. Portable export writes one MiniPerf workload, `load.yaml`. Each compatible worker generates the JMX locally and stages its pinned helper for correlation.

Start with resolved HTTP requests and explicit statuses. Save this example as `reviewed.yaml`. Compilation and package inspection work offline. For runtime AI assertions, use the standard export and bridge instead.

```yaml
version: 1
execution:
  - executor: http
    scenario: orders
    concurrency: 2
    iterations: 3  # Three full visits per user
scenarios:
  orders:
    steps:
      - id: reserve
        request:
          method: POST
          url: http://127.0.0.1:8787/reserve
          status: 201
          extract:
            order: '$.orders[0].id'  # First order in this response
      - id: lookup
        request:
          url: http://127.0.0.1:8787/lookup
          query:
            ref: '${order}'  # Same origin, same visit
          status: 200
```

```sh
miniperf compile reviewed.yaml --executor jmeter --portable --output load-jmeter
cat load-jmeter/load.yaml
miniperf project pack load-jmeter/load.yaml --json
```

Review the schedule, destinations and extraction rule. For existing `extract-jsonpath`, `extractJsonpath` or `params` mappings, see the [correlation rules](correlation.md). Two users × three iterations × two requests gives a budget of 12 requests. To check the CLI output against the SDK, install `@maxoperf/miniperf` locally and run the following from the same directory.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableJmeter} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableJmeter(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-jmeter/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

For a local run with JMeter and Java installed, start the modified store from the [array correlation exercise](correlation.md). Confirm that `/reserve` returns an `orders` array before running `miniperf -n load-jmeter/load.yaml`.

For MaxoPerf, replace the loopback URLs in the source with an authorized service reachable by every worker. Recompile to a fresh directory and check the new revision. Follow the [managed project handoff](cloud-scale.md) with the new `load.yaml` as the entry point. Push the reviewed revision, register it, then preview and authorize the run separately. Confirm that your deployment and worker release support portable JMeter API plans before launch. Local packaging alone cannot establish that support.

## Package the same test for Locust

Reuse `reviewed.yaml` from the JMeter example. Keep `executor: http` in the source and choose Locust at export. The fixed schedule gives each user three full visits. With two users and two requests per visit, the plan budgets 12 requests. Ordinary Locust `requests` lists count individual request slots instead.

```sh
miniperf plan reviewed.yaml --executor locust --portable
miniperf compile reviewed.yaml --executor locust --portable --output load-locust
cat load-locust/load.yaml
miniperf project pack load-locust/load.yaml --json
```

The SDK produces the same single file. Run this from the directory containing `reviewed.yaml` with the package installed locally.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableLocust} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableLocust(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-locust/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

With Locust installed and the same modified store running, use `miniperf -n load-locust/load.yaml`. The worker generates the Python script, request data and correlation helper locally. Each lookup uses the first order ID from its own visit. Keep the fixed schedule free of overrides. To change it, edit the source and compile to a fresh directory.

For MaxoPerf, repeat the target and revision checks above with `load-locust/load.yaml`. Verify that the deployment supports portable Locust steps before registration. For a direct Python export or runtime AI assertions, omit `--portable` and follow the native instructions above.

## Package the same test for Gatling

Use the JMeter example’s `reviewed.yaml` unchanged. The portable export writes one `load.yaml` with the resolved requests, indexed extraction and same-origin query. These commands work offline.

```sh
miniperf plan reviewed.yaml --executor gatling --portable
miniperf compile reviewed.yaml --executor gatling --portable --output load-gatling
cat load-gatling/load.yaml
miniperf project pack load-gatling/load.yaml --json
```

With the SDK installed locally, compare the CLI and SDK output before running.

```sh
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {compilePortableGatling} from '@maxoperf/miniperf';

const yaml = await readFile('reviewed.yaml', 'utf8');
const {files, summary} = compilePortableGatling(yaml);
assert.deepEqual(Object.keys(files), ['load.yaml']);
assert.equal(files['load.yaml'], await readFile('load-gatling/load.yaml', 'utf8'));
console.log(summary.requests, 'planned requests');
JS
```

For local execution, start the modified store from the [array correlation exercise](correlation.md). Use a trusted JDK with `javac` and an already bootstrapped Maven wrapper with its populated offline repository. For example, set `GATLING_HOME` to an absolute path to the Gatling 3.13.5 Maven bundle and `JAVA_HOME` to a JDK 21 installation.

```sh
export MINIPERF_GATLING_PATH="${GATLING_HOME:?Set GATLING_HOME}/mvnw"
export MINIPERF_GATLING_MAVEN_REPOSITORY="$GATLING_HOME/.m2/repository"
export MINIPERF_GATLING_JAVA_HOME="${JAVA_HOME:?Set JAVA_HOME}"
miniperf -n load-gatling/load.yaml
```

MiniPerf generates the Java simulation and correlation helper locally. Two users repeat the two requests three times each, for a budget of 12 requests. Keep the fixed schedule free of overrides. Edit the source and recompile to change it. For direct Java export or runtime AI assertions, omit `--portable`. A successful package check establishes local validity only.

## Package a deterministic k6 test

Use `generated/reviewed.yaml` from the HTTP instruction example. The portable export puts the load schedule in `load.yaml` and embeds the correlation helper in `main.js` when needed. Keep both files together.

```sh
miniperf compile generated/reviewed.yaml --executor k6 --portable --output load
cat load/load.yaml
cat load/main.js
```

Use a target you control before running `miniperf load/load.yaml`. Each user runs the configured number of iterations. With three users and two iterations, a two-worker deployment assigns four iterations to one worker and two to the other. A slow user keeps its own two iterations. Change the source and recompile to adjust this schedule. Older portable v1 scripts retain their shared budget until recompiled. This export rejects runtime AI checks. Use the native runtime bridge above for those tests. Creating the files does not upload them or launch a MaxoPerf run.

## Verify request headers and bodies on loopback

Send a JSON order and a plain text note to a local receiver. It returns 422 if the method, path, headers or body differ from the expected values. You need Node.js 22.12+, a POSIX shell and k6 on your PATH. Install the CLI with `npm install -g @maxoperf/miniperf`. You can also substitute `npx @maxoperf/miniperf` for `miniperf`. No provider or account is required.

Save this as `orders.yaml` in a new directory. Use synthetic values throughout. Generated files contain the literal headers and bodies.

<!-- file: orders.yaml -->
```yaml
version: 1
headers: {X-Store: books}          # Project default for both requests
execution:
  - executor: http
    scenario: orders
    concurrency: 1
    iterations: 1
scenarios:
  orders:
    headers: {X-Desk: counter}     # Scenario default
    steps:
      - id: create
        request:
          method: POST
          url: http://127.0.0.1:8788/orders
          headers: {x-desk: web}   # Override only for this request
          json: {item: atlas, quantity: 2}
          status: 201
      - id: note
        request:
          method: PUT
          url: http://127.0.0.1:8788/orders/note
          body: "Gift wrap"        # Send text without JSON quotes
          status: 204
```

Header names match without regard to case. A request overrides its scenario, which overrides the project. Set a name to `null` to remove an inherited header.

- Use printable ASCII strings for header values. Request headers also accept finite numbers and booleans. Each scope and the merged result allow up to 128 headers and 32 KiB of names and values.
- For POST, PUT, PATCH or DELETE choose at most one of `json` and `body`. GET and HEAD take neither. JSON defaults to `application/json` and text to `text/plain;charset=UTF-8`. An explicit `Content-Type` takes precedence. Keep each serialized body within 32 KiB.
- Use public literal values only. The exporter rejects repeated names within a scope, interpolation, transport controls such as `Host` and credential headers such as `Authorization`.

Start the receiver in one terminal. It prints only the method, path and verdict.

```sh
node --input-type=module <<'JS'
import {createServer} from 'node:http';
import {text} from 'node:stream/consumers';

createServer(async (req, res) => {
  const body = await text(req);
  const desk = req.headers['x-desk'];
  const type = req.headers['content-type']?.split(';')[0];
  const create = req.method === 'POST' && req.url === '/orders'
    && desk === 'web' && type === 'application/json'
    && body === '{"item":"atlas","quantity":2}';
  const note = req.method === 'PUT' && req.url === '/orders/note'
    && desk === 'counter' && type === 'text/plain' && body === 'Gift wrap';
  const ok = req.headers['x-store'] === 'books' && (create || note);
  console.log(req.method, req.url, ok ? 'PASS' : 'FAIL');
  res.writeHead(ok ? (create ? 201 : 204) : 422).end();
}).listen(8788, '127.0.0.1');
JS
```

In a second terminal, review the target URLs and generated script before authorizing traffic. Choose a new output directory each time you compile.

```sh
miniperf plan orders.yaml --executor k6
miniperf compile orders.yaml --executor k6 --output orders-k6
cat orders-k6/main.js
miniperf run orders.yaml --executor k6 --allow-generated --json
```

For the SDK equivalent, run `npm install @maxoperf/miniperf` locally and save this as `orders.mjs`. Run `node orders.mjs` to send another pair of requests. The origin check runs before k6 starts.

```js
import {readFile} from 'node:fs/promises';
import {compileNativeApi, runNativeApi} from '@maxoperf/miniperf';

const yaml = await readFile('orders.yaml', 'utf8');
const {plan, summary} = compileNativeApi(yaml, 'k6');
if (summary.requests !== 2 || summary.runtimeCalls !== 0 ||
    plan.steps.some(step => new URL(step.url).origin !== 'http://127.0.0.1:8788')) {
  throw Error('Unexpected target or budget');
}
const result = await runNativeApi(yaml, 'k6', {
  signal: AbortSignal.timeout(30000), allowGenerated: true,
  // Capture application timings separately from runtime AI decisions.
  sample({label, elapsedMs, passed}) {
    console.log(label, elapsedMs, 'ms', passed ? 'PASS' : 'FAIL');
  }
});
console.log(result.observed);
if (!result.ok) process.exitCode = 1;
```

The optional `sample` callback works with k6, JMeter, Locust and Gatling. It receives the request step ID as `label`, completion time in Unix milliseconds as `timestampMs`, measured `elapsedMs`, and `passed`. Check for `responseCode` before using it. Some engines omit the HTTP status. Samples come from native results during collection, so use their timestamps for charts. Use `runtime.onReceipt` for decision outcomes and check the final run status before accepting a report.

Each run should report two requests and zero failures. Check for `POST /orders PASS` followed by `PUT /orders/note PASS` in the receiver terminal. Change the note to `No wrapping` and rerun to see the second check fail. Stop the receiver with Ctrl+C.

## Compile a shared API flow with scoped guidance

Check two books with the same HTTP flow. These commands plan and compile offline. They make no requests to the bookstore or a model. Use Node.js 22.12+ with the MiniPerf CLI and the local `@maxoperf/miniperf` package installed.

In a new subdirectory of that project, save `stock.yaml`. Run all the commands below from this subdirectory. The caller supplies the item. The runtime assertion reads the response to the preceding request.

```yaml
parameters: {item: string}
directives: [Check the stock field]  # Applies to both callers
steps:
  - id: lookup
    request:
      method: GET
      url: "http://127.0.0.1:8787/books/${item}"
      status: 200
  - id: available
    mode: runtime
    ai: "Is ${item} available?"
```

Save `shelf.yaml` beside it. Each call gets its own ID and a different quantity rule.

<!-- file: shelf.yaml -->
```yaml
version: 1
directives: [Use only the response]
execution:
  - executor: http
    scenario: shelf
scenarios:
  shelf:
    directives: [Ignore preorders]
    steps:
      - id: single
        use: ./stock.yaml
        with: {item: atlas}
        directives: [Require one copy]  # Only for atlas
      - id: pair
        use: ./stock.yaml
        with: {item: guide}
        directives: [Require two copies]
```

```sh
miniperf plan shelf.yaml --executor k6
miniperf compile shelf.yaml --executor k6 --output shelf-k6
cat shelf-k6/reviewed.yaml
```

Expect two planned requests and two potential runtime decisions. Inspect `single.available` and `pair.available`. Each instruction includes project, scenario, flow and call guidance in that order. Step and AI directives, if present, come last before the question. Use guidance for response assertions. Keep HTTP request instructions free of directives.

To freeze the inputs, save `shelf.mjs`. The CLI reads current dependencies on each compile. Choose a fresh output directory for each export. The SDK can instead reuse a reviewed copy of the root YAML and its dependency pins. Only `expandNativeApi` resolves flow files. Pass the resulting YAML to `compileNativeApi`.

```js
import {readFile, writeFile} from 'node:fs/promises';
import {compileNativeApi, expandNativeApi} from '@maxoperf/miniperf';

const read = file => readFile(file, 'utf8');
if (process.argv[2] === 'capture') {
  const source = await read('shelf.yaml');
  const {yaml, pins} = expandNativeApi(source, process.cwd());
  if (yaml !== await read('shelf-k6/reviewed.yaml')) throw Error('Review changed inputs');
  await writeFile('snapshot.json', JSON.stringify({source, pins}, null, 2), {flag: 'wx'});
}
const {source, pins} = JSON.parse(await read('snapshot.json'));
const {yaml} = expandNativeApi(source, process.cwd(), {pins, frozen: true});
const {steps} = compileNativeApi(yaml, 'k6');
for (const step of steps) console.log(step.stepId, step.instruction);
```

```sh
node shelf.mjs capture
node shelf.mjs
```

Edit `stock.yaml` and run `node shelf.mjs` again. The questions stay unchanged. Frozen expansion rejects missing pins and mismatched digests. Protect `snapshot.json` as source code. It contains the file contents, and anyone who can edit it can replace both the content and its digest.
