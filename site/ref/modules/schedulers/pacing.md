# pacing scheduler: the built-in user schedule

The pacing scheduler decides when each user of a journey starts an iteration, from the ramp, hold time, iteration cap and arrival rate of the execution row. It is the default, so you use it without naming it.

The example needs `node examples/engines/load-lab/server.mjs`, a loopback server on port 8787.

<!-- file: load.yaml -->
```yaml
version: 1
scenarios:
  browse:
    steps:
      - request: http://127.0.0.1:8787/
execution:
  - scenario: browse
    executor: http
    concurrency: 4
    rampUp: 2s
    holdFor: 5s
    arrivalRate: 5
    scheduler: {plugin: "miniperf:pacing"}
```

```sh
miniperf run load.yaml --output results
```

Users start over 2 seconds and new iterations are admitted for 7 seconds in total, at most 5 per second. The summary shows the completed iterations and users. Without the `scheduler` line the run is the same.

## Settings

The part takes no options of its own. It reads these keys of the `execution` row.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `concurrency` | 1 to 10,000, default 1 | Users per browser. |
| `rampUp` | duration, zero | Spreads first starts evenly over this time. |
| `holdFor` | duration, unset | Admission time after the ramp. |
| `duration` | duration, unset | Total admission time with the ramp. Choose this or `holdFor`. |
| `iterations` | positive integer | Cap per user. Default 1 without a time limit, no cap with one. |
| `arrivalRate` | positive number, unset | Iteration starts per second, shared by all users of the row. |
| `initialConcurrency` | 1 to `concurrency`, unset | Users to start with, then change live. Needs a time limit and no `iterations`. |
| `rampWorkers` | 1 to `concurrency`, unset | Independent ramps, one per worker. Needs `executor: http` and `rampUp`, without `driver`, `arrivalRate` or `initialConcurrency`. |

Bare numbers are seconds. Units are `ms`, `s`, `m`, `h` and `d`. `ramp-up`, `hold-for`, `arrival-rate`, `ramp-workers` and `initial-concurrency` are accepted too.

## Limits and errors

- A duration other than `rampUp` must be greater than zero.
- Work already in progress finishes after the deadline.
- A slow iteration can keep the run below `arrivalRate`. Missed start slots are not replayed as a burst after a pause.
- You can pause, resume and stop the schedule while it runs.

## Related

- [Set users, ramp-up and rate](../../../guides/pace-users.md)
- [Execution and pacing](ref-journey.html#execution-and-pacing)
- [Write a scheduler plugin](../../../guides/engine-plugins.md)
- [Example project: resize a timed journey](../../../../examples/api/journey/resize.yaml)
