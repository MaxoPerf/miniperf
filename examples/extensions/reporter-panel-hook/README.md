# Test reporting, terminal panels and cleanup
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. The verifier drives the plugin with local events and an abort signal.

```sh
node --test examples/extensions/reporter-panel-hook/verify.test.mjs
```

Expect one flush and a successful teardown after cancellation. Check that empty metrics stay unmeasured. Remove the disposable checkout after saving any results.

[Watch how transaction outcomes appear in the terminal](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/terminal-results.png)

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
