# Convert saved functional cases into JUnit XML

From the folder containing `examples/`, use the installed MiniPerf CLI. Keep [cases.ldjson](cases.ldjson) beside the configuration. This replay is offline.

```sh
cd examples/performance/functional-replay
miniperf -n replay.yml
```

Inspect checkout.xml for the recorded failure. If a row cannot be parsed, restore the original LDJSON. Remove the replay-output directory and generated XML when done.

[Watch the functional replay](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-functional-replay-replay-yml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-functional-replay-replay-yml.png)

## Project files

- [Turn saved functional cases into a JUnit report](replay.yml)

[All examples](../../README.md)
