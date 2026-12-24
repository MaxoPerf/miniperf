# Run AI checks without an account
<!-- navigation {"group":"ai"} -->

MaxoPerf answers a small number of runtime AI checks each day without an account or a key. Use them to try a live check before you [set up your own provider](choose-provider.md).

## Use MaxoPerf runtime AI without an account

Use a MaxoPerf API with free evaluation enabled. Start with the [library example](../../examples/api/journey/free-runtime.yaml). The first command works offline. The second asks a configured local MaxoPerf server for your network’s free allowance. Neither starts a browser.

The file [`free-runtime.yaml`](../../examples/api/journey/free-runtime.yaml):

<!-- file: examples/api/journey/free-runtime.yaml -->
```yaml
# Compare a text assertion with a visual verdict
# After opening /record, the scenario clicks #reserve and checks the output text.
# The runtime assertion then asks whether Reserved is visible on the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/record
      - click: {css: "#reserve"}
      - assertText: {locators: [{by: id, value: status}, {by: css, value: "output"}], expected: Reserved}
      - ai:
          action: assert
          mode: runtime
          instruction: Check that the library page visibly confirms the reservation with Reserved.
```

```sh
miniperf plan examples/api/journey/free-runtime.yaml --explain
miniperf plan examples/api/journey/free-runtime.yaml --check-free --runtime-endpoint http://127.0.0.1:3000 --json
```

The example has one visual step, so expect one initial decision and at most three including follow-ups. For other projects, `null` means demand is unknown. A check sends one anonymous GET to `/v1/miniperf/runtime/allowance`. The server sees your network address. The YAML, targets, credentials and images stay local. The check creates no session and reserves no capacity. A journey plan uses the MaxoPerf origin that `run` would use, read from `--runtime-endpoint`, the environment or saved `maxoperf` settings. A plan with `--executor` reads neither environment nor saved settings: pass `--runtime-endpoint`, or the same `--runtime-provider` profile as `run`, to both commands. CLI, MCP and SDK return the same fields.

Read `freeRuntime` in the JSON before deciding whether to run.

| Field | How to use it |
| --- | --- |
| `code` | Proceed only if `available`. `exhausted` is a stop even with unused decisions left: do not switch providers or start a run. |
| `freeRemaining` | Decisions left under the network and global daily limits. |
| `remaining` | Maximum decisions for a new run (30). Compare demand against the smaller of this and `freeRemaining`. |
| `initialDecisions`, `peakDemand` | Local estimates across selected scenarios, browsers, users and iterations. |
| `resetAt` | Next daily reset in UTC. |

A successful check can report exhaustion with exit code 0. If the check itself fails, MiniPerf reports an error. Never treat a failed lookup as free capacity. Start the library fixture as described above before executing the test.

```sh
miniperf run examples/api/journey/free-runtime.yaml \
  --runtime-provider maxoperf --runtime-endpoint http://127.0.0.1:3000 --json
```

Replace the example origin with the API you trust. A remote origin must use HTTPS. Omitting the endpoint selects `https://app.maxoperf.com`. This [example](../../examples/api/journey/free-runtime.yaml) clicks the button locally, checks the exact status text, then sends one visual check to the evaluator. The browser stays on your computer. No test upload, login, API key, card or fleet allocation is involved. A separate compiler can still use `--compile-provider`.

```js
import {freeRuntimeAllowance, runJourney} from '@maxoperf/miniperf';

const capacity = await freeRuntimeAllowance({origin: 'http://127.0.0.1:3000'});
if (capacity.code !== 'available') throw new Error('Try again at ' + capacity.resetAt);

const report = await runJourney('examples/api/journey/free-runtime.yaml', {
  signal: AbortSignal.timeout(60000),
  directory: '.miniperf/results/library-free',
  freeRuntime: {
    origin: 'http://127.0.0.1:3000',
    onUsage: ({remaining, freeRemaining, resetAt}) =>
      console.error({remaining, freeRemaining, resetAt})
  }
});
console.log(report.completed);
```

The client first sends a fresh run identifier and hashes of up to 256 distinct runtime instructions. During evaluation it sends the instruction with effective guidance, a masked screenshot and visible element facts. Visible content can still contain private information. Mark sensitive page regions with `data-runtime-ai-redact` and keep secrets out of instructions. The typed input value stays local. Hosted tool calls are currently unsupported and cause a preflight error.

With `--json`, usage events go to stderr and the run summary goes to stdout. `remaining` is the run budget and `freeRemaining` is the currently available free capacity. Daily capacity is shared by clients at the same network address and subject to a global limit. `resetAt` is UTC. The client closes its short-lived session when the run finishes. If capacity runs out, wait for the reset or explicitly select another evaluator. MiniPerf never buys additional capacity, retries a decision or switches providers on your behalf.

### Check HTTP responses with the same free allowance

For native runtime assertions, `runNativeApi` checks that each verdict matches the current attempt. No additional YAML is needed. The bridge reserves two of the 128 redaction slots for its token and the attempt ID. If request values and explicit secrets exceed the remaining 126 slots, execution stops before the engine starts.

Use the [native API guide’s `api.yaml` and loopback bookstore](native-api.md). Two users run three iterations with one response assertion each. Select the same executor for both commands. Use `k6`, `jmeter`, `locust` or `gatling` on a POSIX host with that engine installed.

```sh
miniperf plan api.yaml --executor k6 --check-free --json
```

Expect six requests and six potential runtime calls. The allowance check sends only an anonymous GET. Browser and API decisions share the same daily allowance. Check that `freeRuntime.code` is `available` and `freeRemaining` covers the plan. The check reserves nothing. `--runtime-budget` applies to `run --executor`. Set a positive integer that covers **all** planned runtime calls across users and iterations, at most 30. The run is admitted only if those calls fit within the smaller of `remaining` and `freeRemaining`.

Start the bookstore and approve the target, generated traffic and evidence sharing before running. The evaluator receives the instruction, HTTP status and redacted response body. The evaluator receives no response headers. Redaction can miss sensitive content, so use public test data. This runs locally without a fleet launch. Omit keys, model overrides and AI tools.

```sh
miniperf run api.yaml --executor k6 --allow-generated \
  --runtime-provider maxoperf --runtime-budget 6 --json
```

Both commands use `https://app.maxoperf.com` by default; `--executor` plans ignore saved and environment settings. To select a different trusted API, add `--runtime-endpoint ORIGIN` (or the same `--runtime-provider` profile) to **both** commands. Use HTTPS or loopback HTTP. For the SDK equivalent, run this alternative once after the same review. Running both versions consumes another six decisions if all checks execute.

```js
import {readFile} from 'node:fs/promises';
import {runNativeApi} from '@maxoperf/miniperf';

const yaml = await readFile('api.yaml', 'utf8');
const origin = 'https://app.maxoperf.com';
const result = await runNativeApi(yaml, 'k6', {
  signal: AbortSignal.timeout(60000),
  allowGenerated: true,
  freeRuntime: {origin, maxCalls: 6}
});
console.log(result.observed, result.runtime);
if (!result.ok) process.exitCode = 1;
```

## Check a response without an account

Use the same bookstore and YAML. With a MaxoPerf API that offers free evaluation, first check whether its daily allowance covers all six calls.

```sh
miniperf plan api.yaml --executor k6 --check-free --json
```

Look for `freeRuntime.code` equal to `available` and `freeRemaining` of at least six; the [allowance rules](#use-maxoperf-runtime-ai-without-an-account) apply. Review the target and use only public test data. The evaluator receives the instruction, HTTP status and masked response body. Masking cannot guarantee that every sensitive value is removed.

```sh
miniperf run api.yaml --executor k6 --allow-generated \
  --runtime-provider maxoperf --runtime-budget 6
```

Pick the same engine for both commands. An `--executor` plan does not read saved or environment settings: for a self-hosted API, pass `--runtime-endpoint ORIGIN` (or the same `--runtime-provider` profile) to both `plan --check-free` and `run`. The default origin is `https://app.maxoperf.com`. This path needs no API key or workspace. The test runs locally and shares its daily decision allowance with visual checks. A free run can request at most 30 decisions ([budget rule](#check-http-responses-with-the-same-free-allowance)). For larger loads, select a provider explicitly or use compiled checks.
