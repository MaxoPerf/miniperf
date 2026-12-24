# shared steps: pass data between virtual users

The shared steps `publish`, `await`, `increment`, `push`, `pop` and `barrier` let virtual users hand over values and wait for each other. Together they are the `shared` part.

```yaml
version: 1
variables:
  shared:
    finished: 0
execution:
  - {scenario: handoff, concurrency: 2, iterations: 1}
scenarios:
  handoff:
    steps:
      - if: 'user.id == 1'
        then:
          - push: {queue: orders, value: {id: 17}}
        else:
          - pop: {queue: orders, timeout: 5s}
            save: order
          - assert: 'order.id == 17'
      - increment: {name: finished}
      - barrier: {name: delivered, count: 2, timeout: 5s}
      - assert: 'shared.finished == 2'
```

Run `miniperf run shared.yaml`. Both users complete. The example needs no server.

## Settings

Declare start values under `variables.shared`. `save`, `sensitive`, `id`, `label` and `hooks` go beside the action.

| Action | Settings | Result |
| --- | --- | --- |
| `publish` | `name`, `value` | Replaces a shared value and wakes readers. |
| `await` | `variable`, `timeout` | Returns the value, waiting until it exists. |
| `increment` | `name`, `by` (integer, 1) | Adds atomically and returns the new number. |
| `push` | `queue`, `value` | Adds one item to a queue. |
| `pop` | `queue`, `timeout` | Removes and returns the oldest item. |
| `barrier` | `name`, `count`, `timeout` | Waits until `count` users arrive. |

`timeout` defaults to `30s`. `timeoutMs` is the same limit as a number. Use one of them. A name can start with `shared.` for a variable.

## Limits and errors

- One value is at most 64 KiB of JSON. All shared variables hold 512 KiB and 1024 names. All queues hold 1024 items and 4 MiB.
- Names have 1 to 256 bytes.
- A timeout fails the step. If one user leaves a barrier, the others in it fail too.
- Every user of a barrier must give the same `count`.
- Several workers need a coordinator. A coordinated run cannot use hooks or project tools.

## Related

- [Share data across workers](../../../guides/coordinate-workers.md)
- [Shared state reference](ref-journey.html#shared-state-and-synchronization)
- [Handoff journey](../../../../examples/api/journey/shared-workers.yaml)
