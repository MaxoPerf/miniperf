# Import a loopback Phantom workload
<!-- navigation {"testType":"Replay","executor":"Phantom","difficulty":"Advanced","requires":["Node.js","Linux","Phantom"],"location":"Local","format":"Phantom config"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. On Linux amd64, point `MINIPERF_TEST_PHANTOM_ROOT` at the extracted Phantom 0.14.0~pre65load5nmu package. The harness fills [loopback.conf](loopback.conf) with a local port, module path and generated schedule.

```sh
node --test test/phantom-replay.test.mjs
```

Check the native case actually passes. A skipped case means the binary root is missing. The tests clean up temporary logs.

[Watch a related results import](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/import-results.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/import-results.png)

The clip runs:

<!-- file: import.yaml -->
```yaml
settings:
  artifactsDir: passed  # Save each import in a separate directory.
execution:
  - executor: external-results-loader
    scenario: checkout
scenarios:
  checkout:
    dataFile: good.jtl  # Resolve the source beside this YAML file.
reporting:
  - module: passfail
    criteria:
      - 'fail>0, continue as failed'  # Read every sample before failing.
```

```sh
miniperf import.yaml
```

[All examples](../../README.md)
