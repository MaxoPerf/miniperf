# Check a prerequisite and monitor a queue
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.12 or later. Run `npm ci` and `npm run build` in the root first. The verifier uses a temporary plugin installation, two synthetic input samples and a local queue metric.

```sh
node --test examples/extensions/pipeline-plugin/verify.test.mjs
```

Expect the installer and both consumers to run. The checks reject a wrong schema version and unreadable backlog. Remove the disposable checkout after saving any results.

[Watch the backlog threshold fail](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/monitor-lag.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/monitor-lag.png)

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
