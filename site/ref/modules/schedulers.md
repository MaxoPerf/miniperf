# Schedulers

A scheduler decides when each user of a journey starts an iteration. You need this part only to replace the default with your own.

The default is `pacing`, written `miniperf:pacing`. A plugin scheduler is `plugin:NAME`, selected on the execution row:

```yaml
# part of a file
execution:
  - scenario: browse
    concurrency: 6
    duration: 30s
    scheduler: {plugin: "burst:waves", with: {everyMs: 2000, size: 3}}
```

A plugin scheduler needs `duration` or `holdFor`, and replaces `rampUp`, `rampWorkers`, `arrivalRate` and `initialConcurrency`. See [write a scheduler](../../guides/engine-plugins.md).

## Schedule users without naming a part

| Key | Effect | Where |
| --- | --- | --- |
| `concurrency` | Number of users | Journey and Workload |
| `rampUp` | Time to bring users online | Journey and Workload |
| `holdFor` | Time after the ramp | Journey and Workload |
| `iterations` | Count limit | Journey (per user). In Workload the unit depends on the engine |
| `arrivalRate` | Iteration starts per second | Journey |
| `throughput` | Target requests per second | Workload, engines that support it |

See [execution and pacing](ref-journey.html#execution-and-pacing), [Workload execution fields](ref-workload.html#execution-fields) and [set users, ramp-up and rate](../../guides/pace-users.md). Schedulers apply to the built-in journey engine. Workload engines such as `jmeter` or `k6` schedule their own threads.
