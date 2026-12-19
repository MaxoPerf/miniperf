# Merge worker percentiles and evaluate a threshold
<!-- navigation {"testType":"Replay","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. This script uses synthetic samples in memory.

```sh
node examples/extensions/result-aggregator/result-aggregator.mjs
```

Expect 19 passes and one 503. The criterion fails even though the p95 stays at 10 ms. If an assertion fails, check both workers contributed their full distributions. Remove the disposable checkout after saving any results.

[Watch filtered terminal results](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
