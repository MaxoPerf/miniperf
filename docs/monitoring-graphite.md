# Monitor Graphite series

Add a Graphite source to a performance test to poll its HTTP render endpoint alongside the workload. Each entry has its own address, polling interval and metrics. Local counters and multiple Graphite sources can run together.

```yaml
services:
  - module: monitoring
    graphite:
      - address: http://127.0.0.1:8080
        label: application
        metrics:
          - app.checkout.queue
          - workers.*.load
        interval: 5s
        from: 1m
        until: 0s
        timeout: 5s
        logging: true
```

Set `address` to an HTTP or HTTPS base URL. A bare host and port use HTTP. A path prefix such as `http://127.0.0.1:8080/graphite` selects `/graphite/render`. Each metric expression is a separate `target` query parameter.

The polling interval and request timeout both default to five seconds. The client converts durations to whole seconds. A zero-second interval polls on every engine check. The timeout must be at least one second. The default `from` lookback follows the bundled client’s convention of 1,000 times the interval in seconds, or 5,000 seconds at the default interval. The default `until` is the current time.

Monitoring listeners receive the last non-null value in each returned series, the returned target name, the configured source label and the wall time of the poll. The default label derives from the address. The render response supplies no unit, so samples use `unspecified`. A series with no measured values produces no sample. Checks between polls can return the same cached sample with its original timestamp. A failed poll clears the cache, emits a warning and retries on the next interval. Render responses are limited to 8 MiB per poll.

CSV logging is off by default. With `logging: true`, `Graphite_logs_<label>.csv` contains one row per poll and one column per configured target. Missing values leave empty cells. If an expression returns different names, such as a wildcard matching several workers, `Graphite_series_<label>.csv` records those returned names and values in separate rows with columns `ts,target,value`. The latter file is created when an expanded series first returns a value.
