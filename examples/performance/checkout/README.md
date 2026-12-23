# Replay a failed checkout without traffic

From the folder containing `examples/`, use the installed MiniPerf CLI. Keep [checkout.jtl](checkout.jtl) beside the YAML. Use a fresh results directory.

The file [`run.yml`](run.yml):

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
miniperf -n -o settings.artifacts-dir=./checkout-results examples/performance/checkout/run.yml
```

Expect exit 3. Of 20 HTTP 200 responses, one said pending. Inspect it with `miniperf inspect ./checkout-results --plain --filter=failed_assertion`. Restore the JTL if there are no samples. Delete checkout-results after inspection.

[Watch the failed assertion change the verdict](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-checkout-run-yml.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/example-checkout-run-yml.png)

The clip runs, from the folder that holds `examples`:

```sh
miniperf examples/performance/checkout/run.yml
```

## Project files

- [Catch a checkout failure hidden behind HTTP 200](run.yml)

[All examples](../../README.md)
