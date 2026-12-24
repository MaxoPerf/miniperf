# Run Siege and ApacheBench

Use Siege for a list of URLs and ApacheBench for one URL. Both run on your machine.

## Run Siege and ApacheBench locally

With Siege and ApacheBench on your path, save this as `classic.yaml` and run `miniperf classic.yaml` against your local HTTP service. Each executor issues four requests. Use different scenario names to see both in the report.

```yaml
modules:
  siege:
    cmdline: --no-parser --no-follow
execution:
  - executor: siege
    scenario: catalog
    concurrency: 2
    iterations: 2
  - executor: ab
    scenario: health
    concurrency: 2
    iterations: 2
scenarios:
  catalog:
    variables:
      ITEM: books
    headers:
      X-Scope: catalog
    requests:
      - http://127.0.0.1:8080/$(ITEM)
  health:
    timeout: 1200ms
    requests:
      - url: http://127.0.0.1:8080/health
        keepalive: false
```

Siege expands `$(ITEM)` from the generated URL file. A scenario `script` selects a native Siege URL file and takes precedence over `requests` and generated variables. Put native variable definitions in that file. Iterations take precedence over `hold-for`. Use scenario `think-time` for delay. Otherwise MiniPerf selects benchmark mode.

For a custom Siege configuration, set `rc-file: custom.rc` on the execution. Both input paths resolve from the project directory. Keep verbose CSV output with full URLs and display IDs enabled. Disable timestamp prefixes. MiniPerf rejects unreadable records and empty reports. Use trusted configuration files and flags. MiniPerf splits `modules.siege.cmdline` on spaces and passes the arguments directly to Siege. Native flags can change the workload or output format.

ApacheBench uses the first request and requires GET. Keep-alive defaults to enabled. A request setting overrides the scenario setting. The timeout rounds up to whole seconds. A hold duration replaces the fixed request count. For exact status per request in mixed runs, use the [instrumented binary](../examples/engines/apachebench/README.md).
