# Authorize a read-only visual assertion
<!-- navigation {"testType":"AI","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js","AI provider"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Read the [runtime assertion contract](https://github.com/MaxoPerf/miniperf/blob/main/docs/runtime-assertion.md). Only a trusted host may supply the socket, handshake, run and step identifiers, allowed origin and previously redacted 320 × 240 PNG. The evaluator may receive the image and charge for inference.

```sh
node examples/extensions/read-only-assertion/read-only-assertion.mjs
```

The authorized assert-cart-ready step prints a receipt. Without the host inputs it must refuse to start. Clear the credentials and delete the disposable PNG afterwards.

[Watch a related runtime evaluation](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/runtime-eval.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/runtime-eval.png)

The clip runs, from the folder that holds `examples`:

<!-- file: examples/api/journey/forest.yaml -->
```yaml
# Check the artwork on a book cover
# Chrome opens the local /forest page. The folded YAML text forms a single runtime
# instruction. With no action specified, the evaluator checks the page.
version: 1
browser: {name: chrome}
scenarios:
  library:
    steps:
      - go: http://127.0.0.1:41417/forest
      - ai:
          mode: runtime
          instruction: >-
            Ensure page shows a picture of a
            book with a forest cover
```

```sh
miniperf run examples/api/journey/forest.yaml
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
