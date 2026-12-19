# Shared state across virtual users

From the folder containing `examples/`, use the installed MiniPerf CLI. Two local users share a queue, a counter and a barrier. No external service is needed.

```sh
miniperf run examples/performance/shared-state/handoff.yaml --json
```

Expect two completed iterations and zero failures. If the barrier times out, check that concurrency and barrier count are both two. Remove the local `.miniperf/results` directory after inspection.

[Watch the handoff complete](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.png)

## Project files

- [Hand an order from one virtual user to another](handoff.yaml)

[All examples](../../README.md)
