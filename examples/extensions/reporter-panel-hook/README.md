# Test reporting, terminal panels and cleanup
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. The verifier drives the plugin with local events and an abort signal.

```sh
node --test examples/extensions/reporter-panel-hook/verify.test.mjs
```

Expect one flush and a successful teardown after cancellation. Check that empty metrics stay unmeasured. Remove the disposable checkout after saving any results.

[Watch how transaction outcomes appear in the terminal](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
