# Merge worker percentiles and evaluate a threshold
<!-- navigation {"testType":"Replay","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. This script uses synthetic samples in memory.

```sh
node examples/extensions/result-aggregator/result-aggregator.mjs
```

Expect 19 passes and one 503. The criterion fails even though the p95 stays at 10 ms. If an assertion fails, check both workers contributed their full distributions. Remove the disposable checkout after saving any results.

[Watch filtered terminal results](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.png)

The clip runs:

<!-- file: examples/engines/load-lab/k6-live.yaml -->
```yaml
# Change the size of a generated k6 test
# The books scenario lists one request for atlas. MiniPerf generates the controlled
# k6 scenario. The execution starts at one user, caps the target at four and holds
# for 30 seconds.
execution:
  - executor: k6
    scenario: books
    concurrency: 1  # Start at one and increase during the run.
    holdFor: 30s    # A timed scenario allows live control.
    liveControl:
      maxVus: 4
scenarios:
  books:
    requests:  # MiniPerf generates the externally controlled k6 scenario.
      - url: http://127.0.0.1:8787/?item=atlas
        label: Find book
```

```sh
miniperf k6-live.yaml
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
