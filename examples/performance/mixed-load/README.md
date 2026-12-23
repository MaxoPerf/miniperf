# Preview a mixed JMeter and k6 project

From the folder containing `examples/`, use the installed MiniPerf CLI. Review [purchase.js](purchase.js) beside group.yaml. Packing without an output file previews the files locally. A managed run needs a reachable target, authorized workers and a budget.

The file [`group.yaml`](group.yaml):

<!-- file: examples/performance/mixed-load/group.yaml -->
```yaml
# Split a mixed workload across two workers
# The catalog request uses three JMeter users. The purchase script uses two k6
# users. Both executions specify two iterations. The script reads TARGET from its
# environment.
execution:
  - scenario: catalog
    concurrency: 3
    iterations: 2
  - scenario: purchase
    executor: k6
    concurrency: 2
    iterations: 2
    env:
      TARGET: http://127.0.0.1:41417
scenarios:
  catalog:
    requests:
      - url: http://127.0.0.1:41417/record
        label: Browse
  purchase:
    script: purchase.js
reporting:
  - module: passfail
    criteria:
      - fail > 0%
```

```sh
miniperf project pack examples/performance/mixed-load/group.yaml --json
```

Expect both files and a revision. Restore the script if the preview fails. No upload or launch occurs and there is no archive to clean up.

[Watch the project preview](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-mixed-load-group-yaml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-mixed-load-group-yaml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf project pack examples/performance/mixed-load/group.yaml
miniperf run examples/performance/mixed-load/group.yaml
```

## Project files

- [Split a mixed workload across two workers](group.yaml)
- [Nest requests inside named transactions](grouped-requests.yaml)
- [Package a request list beside an authored k6 script](load.yaml)
- [Count requests in a generated Locust test](locust.yaml)
- [Generate k6 traffic with a shared origin and headers](requests.yaml)

[All examples](../../README.md)
