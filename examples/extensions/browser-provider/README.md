# Test a browser executor with a fake launcher
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. This executor test uses a fake page and sends no traffic.

```sh
node --test examples/extensions/browser-provider/verify.test.mjs
```

Expect a title of Shop and both resources closed after a simulated navigation failure. Check the launcher cleanup if either test fails. Remove the disposable checkout after saving any results.

[Watch an SDK conformance check](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/sdk-check.png)

The clip runs:

<!-- file: examples/extension/run.yaml -->
```yaml
# Measure local file reads with a custom executor
# The plugins list names the installed npm package. The executor name combines the
# manifest ID stock with the contribution lookup. The params select atlas and request
# three reads.
settings:
  # Name of the installed npm package.
  plugins: [local-stock-probe]
  artifactsDir: results
execution:
  # Manifest ID and executor ID.
  - executor: stock:lookup
    scenario: books
    params: {sku: atlas, reads: 3}
scenarios:
  books: {requests: []} # Local file reads only.
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf sdk check node_modules/local-stock-probe/index.mjs --invalid invalid.json
miniperf run run.yaml --allow-unsigned-plugin
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
