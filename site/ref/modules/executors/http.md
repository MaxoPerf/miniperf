# http executor: MiniPerf's own HTTP engine

Runs the steps of a journey with MiniPerf's built-in HTTP client, with no other load tool. Use it for API load tests with extraction, checks and cookies per user.

The example needs `node examples/engines/load-lab/server.mjs`, a loopback server on port 8787.

<!-- file: catalog.yaml -->
```yaml
version: 1
execution:
  - scenario: catalog
    executor: http
    concurrency: 2
    iterations: 3
scenarios:
  catalog:
    steps:
      - request: {url: "http://127.0.0.1:8787/?item=atlas", status: 200}
```

```sh
miniperf run catalog.yaml --output results
```

The summary shows 6 completed iterations and no failures, and `results/` holds the measurements.

## Settings

| Setting of the `execution` row | Type and default | Meaning |
| --- | --- | --- |
| `scenario` | name, required | Scenario from `scenarios`. |
| `executor` | `journey` (default), `http` or `browser` | See below. |
| `driver` | unset | `k6`, `jmeter`, `locust` or `gatling` sends the same journey with that engine. Needs `executor: http`, one scenario, one row and fixed iterations. Ramp-up needs declared AI controls. `native` means the built-in engine. |
| `concurrency`, `rampUp`, `holdFor`, `duration`, `iterations`, `arrivalRate` | see [pacing](ref-scheduler-pacing.html) | When users start and stop. |
| `rampWorkers` | unset | Independent ramps. Needs `executor: http` and `rampUp`. |

The keys of a `request` step (method, headers, body, `timeout` of 30s, redirects, cookies, retry) are under [HTTP request keys](ref-journey.html#http-request-keys).

### journey, http and browser

`journey` is the default. It starts a browser only for users whose steps need one. `http` states that the row is an HTTP test: AI steps judge HTTP responses, and `driver` engines, `rampWorkers` and HTTP `transport` or `requestHooks` plugins are allowed. It does not forbid browser actions: a `go` step still starts a browser. Workload engines such as `jmeter` are not selected here: in a `version: 1` file `executor` takes only these three values.

## Limits and errors

- `concurrency` is at most 10,000, and the total of all rows and browsers is at most 10,000 locally.
- Another `executor` value stops with `Use the native script entry point for external executors`.
- A failed step ends that user and the run exits 1, unless a `fail` criterion allows an error budget.
- A local run splits users over CPU cores (`--cores`).

## Related

- [Journey YAML](ref-journey.html)
- [Set users, ramp-up and rate](../../../guides/pace-users.md)
- [Design a load test](../../../guides/performance.md)
- [Example project: datasets and headers](../../../../examples/api/journey/datasets.yaml)
