# Share a counter between service instances
<!-- navigation {"testType":"Extension","executor":"MiniPerf SDK","difficulty":"Advanced","requires":["Node.js"],"location":"Local","format":"JavaScript"} -->

Use a disposable [repository checkout](https://github.com/MaxoPerf/miniperf) with Node.js 22.16 or later (not 23). Run `npm ci` and `npm run build` in the root first. Two direct service calls share an in-memory namespace without network access.

```sh
node --test examples/extensions/shared-state-provider/verify.test.mjs
```

The events should count 1, 2 and 3. If cancellation still increments the count, check the abort signal before each update. Remove the disposable checkout after saving any results.

[Watch a related shared-state handoff](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-shared-state-handoff-yaml.png)

The clip runs, from the folder that holds `examples`:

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
miniperf run examples/performance/shared-state/handoff.yaml
```

[Extending MiniPerf](https://github.com/MaxoPerf/miniperf/blob/main/site/guides/extending.md) · [All examples](../../README.md)
