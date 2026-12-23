# Convert saved functional cases into JUnit XML

From the folder containing `examples/`, use the installed MiniPerf CLI. Keep [cases.ldjson](cases.ldjson) beside the configuration. This replay is offline.

The file [`replay.yml`](replay.yml):

<!-- file: examples/performance/functional-replay/replay.yml -->
```yaml
# Turn saved functional cases into a JUnit report
# The functional consolidator reads cases.ldjson using the functional-ldjson
# format. Error body capture is off. The JUnit reporter writes checkout.xml.
settings:
  aggregator: functional-consolidator
  artifactsDir: replay-output
  captureErrorBodies: false
execution:
  - executor: external-results-loader
    scenario: checkout
    dataFile: cases.ldjson
    dataFormat: functional-ldjson
scenarios:
  checkout: {}
reporting:
  - module: junit-xml
    filename: checkout.xml
```

```sh
cd examples/performance/functional-replay
miniperf -n replay.yml
```

Inspect checkout.xml for the recorded failure. If a row cannot be parsed, restore the original LDJSON. Remove the replay-output directory and generated XML when done.

[Watch the functional replay](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-functional-replay-replay-yml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-functional-replay-replay-yml.png)

The clip runs, from the folder that holds `examples`:

```sh
cd examples/performance/functional-replay && miniperf -n replay.yml 2>&1 | tail -2 && jq .verdict replay-output/miniperf-verdict.json
```

## Project files

- [Turn saved functional cases into a JUnit report](replay.yml)

[All examples](../../README.md)
