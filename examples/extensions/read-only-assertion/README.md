# Authorize a read-only visual assertion
<!-- navigation {"testType":"AI","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js","AI provider"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. Read the [runtime assertion contract](https://github.com/MaxoPerf/miniperf/blob/main/docs/runtime-assertion.md). Only a trusted host may supply the socket, handshake, run and step identifiers, allowed origin and previously redacted 320 × 240 PNG. The evaluator may receive the image and charge for inference.

```sh
node examples/extensions/read-only-assertion/read-only-assertion.mjs
```

The authorized assert-cart-ready step prints a receipt. Without the host inputs it must refuse to start. Clear the credentials and delete the disposable PNG afterwards.

[Watch a related runtime evaluation](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/runtime-eval.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/runtime-eval.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
