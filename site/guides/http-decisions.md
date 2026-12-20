# Turn an API response into a decision
<!-- navigation {"short":"Turn an API response into a decision","group":"ai"} -->

Constrain which request a model may send. Compare live decisions with a fixed set of compiled requests.

## Let runtime AI follow an API response

Ask a model which request to send next, then check its answer with exact rules. In an `executor: http` scenario a runtime step reads the preceding response. `ai.action` selects what it may do.

```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - request: {url: "http://127.0.0.1:8787/orders", status: 200}
      - ai:
          mode: runtime
          action: act
          instruction: Open the newest order
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET]
            calls: 1
      - ai: {mode: runtime, action: read, instruction: the order id}
        save: orderId
      - ai: {mode: runtime, instruction: The order is paid}
```

- `act` sends one request without a body. `type` sends your `input` as the body. The model never receives it, so allow a method other than GET and HEAD.
- `read` returns one string, number or boolean from the response. The model names a JSONPath and MiniPerf reads the value. Private and masked fields fail.
- `assert` is the default and sends nothing.

Review `allow` as you would a request. `origins` lists exact HTTP(S) origins without paths or wildcards. `methods` defaults to `[GET]`. `calls` limits the requests each virtual user may send from this step during the whole run, so count your iterations. `plan --explain` counts one decision per step and the run stops at 30 decisions.

MiniPerf never follows a redirect from a follow-up. Project headers without a `headerRules` scope stay on the origin of the previous response. Response text is untrusted and can only steer the choice within your lists. A denied choice fails the step with `RUNTIME_AI_REQUEST_DENIED` and sends nothing. A spent budget records `RUNTIME_AI_CALL_BUDGET_EXCEEDED`. Request bodies and responses are limited to 32 KiB.

Add `tools` to consult a project tool or MCP method before the decision, with the same grants and `--trust-tools` as [browser steps](project-tools.md#let-ai-consult-a-tool). Run with `--provider` or `--runtime-provider`. Frozen runs call the model for these declared steps only.

The k6, JMeter, Locust and Gatling drivers, both `driver:` journeys and `run --executor`, support `assert`, `act`, `type`, `read` and `tools` with the same `allow` lists and call budgets. Pass `--trust-tools` for tools. They differ from the built-in runner in these ways.

- `type` input is a public literal. It cannot use `${...}`.
- A value from `read` can only feed a later `query` on the same origin. After `act` or `type` with several allowed origins, it cannot be sent.
- Follow-ups use the project and scenario headers on the same origin. Report rows use the ID of the `act` or `type` step, or its generated ID in a journey.
- A refused choice stops the k6 or Gatling run, stops that user in JMeter, and records a failed result in Locust. None of them passes.
- The JMeter export keeps no cookies between requests, follow-ups included.

Managed and free evaluation support `assert` without tools. They reject the other actions.

`plan --explain` lists the destinations of each step offline. The [runnable order desk](../../examples/ai/http-runtime/shop.yaml) has a [local server](../../examples/ai/http-runtime/server.mjs).

```sh
node examples/ai/http-runtime/server.mjs
```

In a second terminal, compile the first request without a model. Then run the frozen steps with your local model.

```sh
miniperf compile examples/ai/http-runtime/shop.yaml
miniperf run examples/ai/http-runtime/shop.yaml --frozen --runtime-provider local \
  --runtime-model local-model --runtime-endpoint http://127.0.0.1:1234/v1
```

## Compile HTTP steps into ordered requests

Decide the requests once, review them and replay them without a model. Add `ai.allow` to a compiled step of an `executor: http` scenario.

```yaml
execution:
  - executor: http
    scenario: shop
scenarios:
  shop:
    steps:
      - ai:
          instruction: Create an order for Ada, then list the orders
          action: [request, request]
          allow:
            origins: ["http://127.0.0.1:8787"]
            methods: [GET, POST]
          formInputs: {"#name": Ada}
```

```sh
miniperf compile orders.yaml --compile-provider local --compile-model local-model \
  --compile-endpoint http://127.0.0.1:1234/v1
miniperf run orders.yaml --frozen
```

- The provider receives the instruction and `allow`. It never receives responses. MiniPerf writes the ordered requests to the lock and sends nothing.
- Every URL needs an allowed origin and method, on compile and on replay. User information, fragments, variables and recognized secrets are rejected. Add `calls` to runtime steps only.
- `action` is optional. Use a list of `request` entries to require that count.
- `formInputs` sends each value once as a urlencoded field. `#name` names the field `name`. `data: synthetic` lets the provider propose fictional fields for your review.
- A literal instruction such as `GET http://127.0.0.1:8787/orders and expect 200` compiles without a provider.
- `--step`, `--until` and `--changed` compile part of the scenario, as for browser steps.
- `--live --allow-generated` sends each request while compiling and keeps no lock if one fails; an earlier request has already happened. It does not share response data, so `--share-page` is rejected. An HTTP scenario never gets an automatic browser pass.
- Requests use project headers, header rules and cookies like authored `request` steps. Redirects are not followed. A lock request without `followRedirects: false` is rejected as modified.
- [`project freeze`](frozen-replay.md#save-a-frozen-copy) writes the reviewed requests into the copy as plain `request` steps. The copy needs no lock or provider, so `ai.allow` no longer applies to it. This also turns `mode: compile-on-run` HTTP steps into a repeatable run.

## Pin the engine version

Add `driverVersion` at the top of a native API project (or `driver-version`) to require an exact k6, JMeter, Locust or Gatling version:

```yaml
version: 1
driverVersion: "0.54.0"
```

MiniPerf reads the installed version before any traffic, on every worker shard. A different or unreadable version fails the run. For Gatling the version is the one MiniPerf writes into the build. `compile --executor` and portable exports refuse a pinned project, because written native files do not check the pin. `plan` and `run` accept it.

## Pin a native HTTP driver

Add `driver: k6`, `jmeter`, `locust` or `gatling` alongside `executor: http` in one execution record. Keep the scenario to literal requests and [runtime AI steps](#let-runtime-ai-follow-an-api-response), with fixed users and iterations. Compile the project, review the target and use `--allow-generated` for local execution. The [bookstore walkthrough](native-api.md) covers provider selection, the decision limit and packing for MaxoPerf.

[Intent YAML reference](https://miniperf.io/library/ref-intent.html) · [Back to the learning paths](../../docs/journeys.md#choose-a-learning-path)
