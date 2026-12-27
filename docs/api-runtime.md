# Host API: evaluate a response

Use `evaluateApiRuntime` inside a MiniPerf executor to check a completed HTTP response against a reviewed instruction. For example, an order endpoint may return HTTP 202 both when it schedules delivery and when it queues a manual review. Ask which state the message describes. Keep status checks and exact field comparisons deterministic.

This library function evaluates one response without issuing a new HTTP request to your application or opening a browser. The host chooses how to connect its executor and provider. The examples below use local fixtures.

## Try a decision offline

Run this example with Node.js 22.16 or later (not 23) from a built checkout or a project with a MiniPerf build that exports `evaluateApiRuntime`. The in-memory provider stands in for a model and answers from a fixture. The second call exercises the budget guard.

```sh
node --input-type=module <<'JS'
import {evaluateApiRuntime} from '@maxoperf/miniperf';

const provider = {
  async decideApi(instruction, evidence, signal) {
    signal.throwIfAborted();
    const {state} = JSON.parse(evidence.response.body);
    return {
      schemaVersion: 2,
      observationId: evidence.observationId,
      kind: 'assertion',
      outcome: state === 'scheduled' ? 'pass' : 'fail',
    };
  },
};

const options = {
  provider,
  signal: new AbortController().signal,
  allowRuntime: true,
  budget: {remaining: 1},
  userBudget: {remaining: 1},
  timeoutMs: 2000,
};
const response = {status: 202, body: '{"state":"scheduled"}'};
for (let i = 0; i < 2; i++) {
  const receipt = await evaluateApiRuntime('Was delivery scheduled?', response, options);
  console.log(receipt.outcome, receipt.reasonCode, receipt.decisions);
}
JS
```

Expect `passed assertion_passed 1` followed by `operational_failure RUNTIME_AI_BUDGET_EXCEEDED 0`.

## Connect an executor

Keep the executor's request ID, virtual user, iteration and step ID with the pending evaluation. Pass a completed `ApiRuntimeResponse` and an `ApiRuntimeOptions` object. Bind the returned `ApiRuntimeReceipt` to that same request. Only `passed` satisfies the assertion. Preserve the native HTTP verdict independently. Never resend a request to obtain a missing decision.

- Set `allowRuntime: true` only after the host has approved the instruction, response disclosure, destination, provider and potential cost. Provide the test's abort signal and a configured provider. There is no automatic provider selection.
- Share one mutable `budget` object across the run and one optional `userBudget` per virtual user. Each `remaining` value is a count of permitted provider dispatches. Both must be positive safe integers for a call to start. The evaluator reserves them synchronously and never refunds a dispatched attempt. A cancelled call can still incur charges.
- Pass `timeoutMs` as a whole number from 1 through 20000. The default is 20000. A deadline or cancellation aborts the provider signal and discards late answers. Custom providers must honor cancellation to release resources.
- Schedule calls outside the HTTP timing interval. The host owns queue capacity, overload handling, user identity, request deduplication and cross-process budget coordination. These in-memory counters cover a single JavaScript process. They do not cap tokens or currency.

## Review what leaves the host

Use a nonblank instruction of at most 2,000 UTF-16 code units, an HTTP status from 100 through 599 and a complete response body of at most 32 KiB in UTF-8. Provide at most 128 optional header entries totaling 32,768 code units. The evaluator accepts `application/json`, `application/*+json`, `text/plain` or no content type. JSON-looking arrays, objects and quoted strings must parse. Oversized, malformed or unsupported evidence fails before dispatch.

The provider receives the instruction, a fresh observation ID, the status, a sanitized body and a redaction flag. It receives no raw headers, request URL, request body, browser image or tool grants. The evaluator removes sensitive JSON fields, checks for echoed credentials and masks recognized URLs and private text. Pass additional exact private strings in `secrets`. Use a minimal approved response projection for sensitive endpoints. Pattern matching cannot identify every confidential value.

## Configure a provider and interpret results

To connect a local Chat Completions server, replace the in-memory provider with one created by `createJourneyProvider`. Set the model and endpoint to match your server. Creating this object sends no data. Passing it to an authorized evaluation starts inference.

```js
import {createJourneyProvider} from '@maxoperf/miniperf';

const controller = new AbortController();
const provider = createJourneyProvider({
  provider: 'local',
  endpoint: 'http://127.0.0.1:8080/v1',
  model: 'local',
  signal: controller.signal,
});
```

The evaluator invokes `decideApi` through the configured provider's text transport. Chat Completions sends the JSON user message `{instruction, evidence}`. The wire reply must wrap exactly one decision as `{"decision": ...}`. The direct `ApiRuntimeProvider` interface returns that decision unwrapped, as in the example. The observation ID must match and only version 2 assertions are valid. A wait, action, tool request, extra field or incomplete event stream fails the check.

| Receipt outcome | Meaning |
| --- | --- |
| `passed` | The provider returned a valid `pass` for this observation. |
| `assertion_failed` | The provider returned `fail` for this observation. |
| `operational_failure` | Evaluation was denied, unavailable, uncertain, cancelled, timed out or invalid. Inspect `reasonCode`. A provider that declines the request reports `RUNTIME_AI_PROVIDER_REFUSED`; rejected credentials report `RUNTIME_AI_NOT_AUTHORIZED`. |

Use `decisions` to distinguish a rejected input from a dispatched attempt. Record `aiMs` separately from service latency and queue wait. The receipt excludes the prompt, response body and raw provider error.

## Ask for a follow-up request or a value

Pass `mode: 'act'` or `mode: 'type'` with `allow: {origins, methods}` to receive a checked `choice: {method, url}` on the receipt. Pass `mode: 'read'` to receive `choice: {value}` taken from the response body. The function never sends a request. The host applies the choice, keeps any request body to itself, disables redirects and enforces its own call budget. A custom provider receives `evidence.mode` and `evidence.allow`, then returns `{kind: 'request', method, url}` or `{kind: 'value', path}` with `schemaVersion: 2` and the `observationId`. It may return `{kind: 'action', op: 'uncertain'}`. See [the YAML form](../site/guides/http-decisions.md#let-runtime-ai-follow-an-api-response).

## Return a typed decision

With [AI flow control](https://miniperf.io/library/ref-journey.html#ai-flow-control), use `planJourney(file, {explain: true})` to review `runtimeAI.peakDemand`. Compile and review the lock before running. The following example assumes the same [local shop](../examples/ai/flow-control/README.md) and reviewed `branch.yaml` as the CLI example. Run from that directory with the matching package available. The shop serves both endpoints on loopback. Use only its synthetic data.

```js
import {createJourneyProvider, runJourney} from '@maxoperf/miniperf';

const signal = AbortSignal.timeout(20000);
const runtimeProvider = createJourneyProvider({
  provider: 'local', model: 'fixture', endpoint: 'http://127.0.0.1:41421/v1', signal
});
await runJourney('branch.yaml', {
  signal, directory: 'branch-results', frozen: true, runtimeProvider,
  onRuntimeReceipt(row) {
    console.log(row.event, row.outcome, row.value, row.skippedSlots);
  }
});
```

A fresh shop returns a passed `false` and skips `then`. Use a new directory for the next run. For no inference, set `strictReplay: true` together with `frozen: true`. The control then fails admission before any request.

A question without a mode can become [a fixed rule or a live answer](../site/guides/http-decisions.md#let-ai-choose-a-rule-or-a-live-answer) when it is compiled. If a run has live questions and no `runtimeProvider`, it stops before the first request. Pass `confirmLive(questions)` to ask the user instead. Return the provider to use, or nothing to stop.

A custom `runtimeProvider` implements `decideControl(instruction, evidence, signal)`. Honor the abort signal and return only the version 3 decision below, copying the current `evidence.observationId`. The Chat Completions adapter and [inference plugin text](inference-providers.md#compile-and-run-journeys) require an outer `decision` field. For a label, return one exact string from `evidence.labels`. A string such as `"false"` cannot answer a boolean question. Extra fields, a stale ID and action or tool replies all fail.

```json
{"schemaVersion":3,"kind":"decision","observationId":"obs-17","value":false}
```

When evidence is insufficient, the built-in Chat Completions adapter also recognizes `{"decision":{"schemaVersion":3,"kind":"uncertain","observationId":"obs-17"}}` with the current ID and no value. It stops with `RUNTIME_AI_DECISION_UNCERTAIN` before either branch. This is a model reply only. A declared case named `uncertain` still requires `"kind":"decision"` and `"value":"uncertain"`.

## Assert over a private socket

`evaluateRuntimeAssertion` is an explicit host API for a version 1 assertion decision over an already-authorized local socket. It does not start a provider or browser, capture a page, redact evidence, or grant access. A trusted host must bind the run, runner, browser and authored step IDs; enforce the exact allowed origin; capture and redact its observation before calling; and explicitly authorize that observation. The API snapshots the observation before authorization so it cannot change while the request is in flight. Do not pass an unredacted screenshot, cookies, secrets or page data from an untrusted source.

The host supplies a fresh invocation and attempt ID, a bounded observation and a private socket handshake. The API supports only `assert` on version 1, sends at most one decision request, validates the response and sends one completion. A failed assertion returns `assertion_failed`; unavailable, denied, interrupted, malformed or unacknowledged decisions never return a pass. It never retries an uncertain operation. The function throws a safe error when transport or completion cannot be confirmed.

[`examples/extensions/read-only-assertion/read-only-assertion.mjs`](../examples/extensions/read-only-assertion/read-only-assertion.mjs) shows the explicit integration seam. It expects a previously redacted 320×240 PNG and policy values supplied by the host. This example does not validate or redact the image; adapting it for a browser requires a trusted capture and masking implementation. Ordinary runs make no model requests through this API unless a host explicitly calls it.
