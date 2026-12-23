# Watch checkout failures during a load ramp

From the folder containing `examples/`, use the installed MiniPerf CLI. In another terminal start `node examples/starter/hero/checkout-server.mjs` on port 8794. Only the local load test runs here.

The file [`checkout-ramp.yaml`](checkout-ramp.yaml):

<!-- file: examples/starter/hero/checkout-ramp.yaml -->
```yaml
# Start 25 users over 20 seconds and watch the MaxoMart checkout fail
# The local checkout confirms every order at low load. As users climb it slows down and returns
# errors. status and assert turn a 503, a 500 or a declined payment into a failed sample,
# and, because of the fail rule below, the user goes on to the next order.
# Start the target first: node examples/starter/hero/checkout-server.mjs
version: 1
execution:
  - executor: http
    scenario: checkout
    concurrency: 25   # Users at the end of the ramp.
    rampUp: 20s       # Users are added evenly over this time.
    holdFor: 8s       # Time at full load after the ramp.
scenarios:
  checkout:
    steps:
      - id: order
        request:
          url: http://127.0.0.1:8794/checkout?item=eco-handbook
          status: 200                          # 503 and 500 fail the step.
          assert: {contains: Order Confirmed!}   # A declined payment also fails.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run examples/starter/hero/checkout-ramp.yaml
```

The target injects errors. Because of the `fail` rule, a failed step does not stop its user: it counts against the [error budget](../../../docs/failure-criteria.md#error-budget). Expect the run to fail as users ramp up. If it cannot connect, check port 8794. Press `q` after the run. Stop the server with Ctrl+C and remove the disposable results.

[Watch the load ramp and the recorded browser checkout](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.png)

The recording runs these commands, with `node site/record-inference.mjs` as a stand-in for the model:

<!-- file: examples/starter/hero/checkout-ai.yaml -->
```yaml
# Guide a visible Chrome through the MaxoMart guest checkout
# Same journey as examples/api/journey/checkout.yaml, with the recorded lock beside it, so each
# plain-language ai line replays as reviewed actions. The photo line (runtime) asks a model to
# look at the screenshot, so pass --runtime-provider, --runtime-model, --runtime-endpoint and
# --runtime-api-key-env, with --frozen to replay the reviewed lock.
# headless: false opens a real Chrome window. Add --break 1 --break 2 --break 4 --break 6 to pause
# before those steps (3 and 5 hold several actions) and press c to continue.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, headless: false, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
export AI_PROVIDER=local
export AI_MODEL=lake
export AI_ENDPOINT=http://127.0.0.1:41417/v1
miniperf run examples/starter/hero/checkout-ramp.yaml
miniperf run examples/starter/hero/checkout-ai.yaml --frozen --runtime-provider "$AI_PROVIDER" --runtime-model "$AI_MODEL" --runtime-endpoint "$AI_ENDPOINT" --break 1 --break 2 --break 3.1 --break 4 --break 5.1 --break 6
```

## Inspect the browser checkout offline

The file [`checkout-ai.yaml`](checkout-ai.yaml):

<!-- file: examples/starter/hero/checkout-ai.yaml -->
```yaml
# Guide a visible Chrome through the MaxoMart guest checkout
# Same journey as examples/api/journey/checkout.yaml, with the recorded lock beside it, so each
# plain-language ai line replays as reviewed actions. The photo line (runtime) asks a model to
# look at the screenshot, so pass --runtime-provider, --runtime-model, --runtime-endpoint and
# --runtime-api-key-env, with --frozen to replay the reviewed lock.
# headless: false opens a real Chrome window. Add --break 1 --break 2 --break 4 --break 6 to pause
# before those steps (3 and 5 hold several actions) and press c to continue.
version: 1
name: MaxoMart guest checkout
browser: {name: chrome, headless: false, timeout: 15s, viewport: {width: 1280, height: 800}}
scenarios:
  guest:
    directives: [{file: maxomart.md}]
    steps:
      - go: https://demo.maxoperf.com/catalog?category=Books
      - ai: Open Eco Handbook
      - ai: Check the title and wait up to 15s for the photo
      - ai: Verify the photo shows a person facing a mountain lake.
      - ai:
          instruction: Perform checkout
          data: synthetic
          directives: [Guest only, Verify $73.42]
      - storeText: {css: '[data-testid="order-id"]'}
        save: orderId
```

```sh
miniperf plan examples/starter/hero/checkout-ai.yaml --frozen --explain
```

Keep the reviewed lock and directives beside the YAML. A live run can submit a guest order to the public demo store and send a screenshot to a billable vision provider. Run only with explicit permission for both operations, headed Chrome, an approved OpenAI-compatible HTTPS endpoint in `AI_ENDPOINT`, a vision model in `AI_MODEL` and a securely supplied `AI_API_KEY`. The recording used GPT-4o through OpenRouter. The guidance panel is an overlay.

```sh
miniperf ai use byo --model "$AI_MODEL" --endpoint "$AI_ENDPOINT" --api-key-env AI_API_KEY
miniperf run examples/starter/hero/checkout-ai.yaml --frozen
```

Press `q` to close the dashboard and unset the key after use.

## Project files

- [Start 25 users and watch the checkout fail](checkout-ramp.yaml)
- [Guide a visible Chrome through the MaxoMart checkout](checkout-ai.yaml)

[All examples](../../README.md)
