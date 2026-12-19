# Watch checkout failures during a load ramp

From the folder containing `examples/`, use the installed MiniPerf CLI. In another terminal start `node examples/starter/hero/checkout-server.mjs` on port 8794. Only the local load test runs here.

```sh
miniperf run examples/starter/hero/checkout-ramp.yaml
```

The target injects errors. Expect the run to fail as users ramp up. If it cannot connect, check port 8794. Press `q` after the run. Stop the server with Ctrl+C and remove the disposable results.

[Watch the load ramp and the recorded browser checkout](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/hero.png)

## Inspect the browser checkout offline

```sh
miniperf plan examples/starter/hero/checkout-ai.yaml --frozen --explain
```

Keep the reviewed lock and directives beside the YAML. A live run can submit a guest order to the public demo store and send a screenshot to a billable vision provider. Run only with explicit permission for both operations, headed Chrome, an approved OpenAI-compatible HTTPS endpoint in `AI_ENDPOINT`, a vision model in `AI_MODEL` and a securely supplied `AI_API_KEY`. The recording used GPT-4o through OpenRouter. The guidance panel is an overlay.

```sh
miniperf run examples/starter/hero/checkout-ai.yaml --frozen --runtime-provider byo --runtime-model "$AI_MODEL" --runtime-endpoint "$AI_ENDPOINT" --runtime-api-key-env AI_API_KEY
```

Press `q` to close the dashboard and unset the key after use.

## Project files

- [Start 25 users and watch the checkout fail](checkout-ramp.yaml)
- [Guide a visible Chrome through the MaxoMart checkout](checkout-ai.yaml)

[All examples](../../README.md)
