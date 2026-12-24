# Tutorial: find out why a test failed

Replay a saved checkout, find a failure behind an HTTP 200 response and see why a good percentile can coexist with a failed test. Neither experiment sends requests.

## Replay the failing assertion

Install the [MiniPerf CLI](https://miniperf.io/library/guide-installation.html) and unpack the [example projects](https://miniperf.io/assets/miniperf-examples.zip) in a fresh directory. Review [the replay rule](../../examples/performance/checkout/run.yml) and [the saved JMeter samples](../../examples/performance/checkout/checkout.jtl).

```yaml
# Catch a checkout failure hidden behind HTTP 200
# The external results loader reads checkout.jtl. The passfail rule marks the run
# failed if any sample fails and lets processing continue.
execution:
  - executor: external-results-loader
    scenario: checkout
    data-file: checkout.jtl
scenarios:
  checkout: {}
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

The file [`run.yml`](../../examples/performance/checkout/run.yml):

<!-- file: examples/performance/checkout/run.yml -->
```yaml
# Catch a checkout failure hidden behind HTTP 200
# The external results loader reads checkout.jtl. The passfail rule marks the run
# failed if any sample fails and lets processing continue.
execution:
  - executor: external-results-loader
    scenario: checkout
    data-file: checkout.jtl
scenarios:
  checkout: {}
reporting:
  - module: passfail
    criteria:
      - fail>0, continue as failed
```

```sh
miniperf -n examples/performance/checkout/run.yml
```

Expect exit code 3. The last checkout is missing the expected text. The criterion marks the run failed, while allowing processing to finish. The summary lists the rule `fail > 0` as `FAILED` with its value, and `miniperf inspect` opens this run again. Check the assertion message as well as the response code. The run did not contact the original application.

## Combine workers correctly

The [aggregation example](../../examples/extensions/result-aggregator/result-aggregator.mjs) uses the package API. Run it from a built source checkout with the dependencies installed.

```sh
node examples/extensions/result-aggregator/result-aggregator.mjs
```

One worker contributes 19 successful transactions of 10 ms each. A second worker contributes one 503 at 1,000 ms. Sort all 20 samples by latency. The 19th sample already covers 95 percent. The last sample determines p99.

| Population | Count | p95 | p99 |
| --- | --- | --- | --- |
| All | 20 | 10 ms | 1,000 ms |
| Passed | 19 | 10 ms | 10 ms |
| HTTP error | 1 | 1,000 ms | 1,000 ms |
| Failed assertion | 0 | Undefined | Undefined |

Merge distributions before computing percentiles. Averaging the two workers’ p95 values would give 505 ms, which describes neither the combined run nor the user experience. The error rate is five percent. A zero-failure criterion therefore fails.

## Diagnose the next run

Start with the time range and scenario. Compare the same labels, sample kinds and outcome groups across runs. Keep transaction rows separate from step rows. Check a failed exchange only when evidence capture was enabled and review it for sensitive data before sharing. Cross-check the [monitoring timeline](monitoring.md), then reproduce the failure with the same test data, executor version and load.

For the wire formats, failure criteria and histogram precision, see [Reading a local run](../../docs/results.md).
