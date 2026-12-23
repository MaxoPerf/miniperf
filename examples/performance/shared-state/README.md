# Shared state across virtual users

From the folder containing `examples/`, use the installed MiniPerf CLI. Two local users share a queue, a counter and a barrier. No external service is needed.

The file [`handoff.yaml`](handoff.yaml):

<!-- file: examples/performance/shared-state/handoff.yaml -->
```yaml
# Hand an order from one virtual user to another
# User 1 pushes order 17. The other user waits up to five seconds to pop it. Both
# increment the shared finished counter before joining the delivered barrier.
version: 1
variables:
  shared:
    finished: 0
execution:
  - scenario: handoff
    concurrency: 2
    iterations: 1
scenarios:
  handoff:
    steps:
      - if: 'user.id == 1'
        then:
          - push:
              queue: orders
              value: {id: 17}
        else:
          - pop: {queue: orders, timeout: 5s}
            save: order
          - assert: 'order.id == 17'
      - increment: {name: finished}
      - barrier: {name: delivered, count: 2, timeout: 5s}
      - assert: 'shared.finished == 2'
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf run examples/performance/shared-state/handoff.yaml --json
```

Expect two completed iterations and zero failures. If the barrier times out, check that concurrency and barrier count are both two. Remove the local `.miniperf/results` directory after inspection.

[Watch the handoff complete](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf run examples/performance/shared-state/handoff.yaml
```

## Project files

- [Hand an order from one virtual user to another](handoff.yaml)

[All examples](../../README.md)
