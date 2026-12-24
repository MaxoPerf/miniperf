# Send results to InfluxDB

Write transaction metrics to InfluxDB while a run is active, for example to show them in a dashboard.

## Send transaction metrics to InfluxDB

This example replays a local JMeter CSV named `data.jtl` into an existing InfluxDB 1.x database. Replace the host, port and database with your own settings. Run `miniperf run.yaml`.

```yaml
settings:
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 99.9]
  influxdb-reporter:
    host: 127.0.0.1
    port: 8086
    database: results
    measurement: perf
execution:
  - executor: external-results-loader
    dataFile: data.jtl
    scenario: {}
reporting:
  - module: influxdb-reporter
    application: shop
    sendData: true
```

MiniPerf pings the server before starting the workload. It checks for closed seconds on the first reporting tick and every 30 seconds afterward, then flushes remaining points at shutdown. Late arrivals replace the affected series at the original second with updated totals. Connection and write failures fail the run. Each request has a 30-second timeout.

For JTL replay, the cumulative concurrency measurement preserves the peak in the reported window. An open second cannot change a previously closed window.

Filter on `application=shop` and the transaction label. `status=all` includes the count, mean response time in seconds and configured percentiles. Use `status=ok` for successes and `status=ko` for failures grouped by response code and message. The latest second in each batch carries nonzero cumulative received bytes (`rb`) and active users (`meanAT`) under `transaction=all`.

Set `percentiles: false` on the reporting entry if the source lacks a histogram. Set `sendData: false` or `send-data: false` to skip both ping and writes. Keep credentials outside version control and use `https: true` for remote servers.
