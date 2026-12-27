# Check a prerequisite and monitor a queue
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. The verifier uses a temporary plugin installation, two synthetic input samples and a local queue metric.

```sh
node --test examples/extensions/pipeline-plugin/verify.test.mjs
```

Expect the installer and both consumers to run. The checks reject a wrong schema version and unreadable backlog. Remove the disposable checkout after saving any results.

[Watch the backlog threshold fail](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/monitor-lag.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/monitor-lag.png)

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
QUEUE_LAG_MS=1001 miniperf --allow-monitor command run.yaml
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
