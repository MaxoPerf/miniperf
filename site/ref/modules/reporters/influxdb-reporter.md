# influxdb-reporter: send metrics to InfluxDB 1.x

Writes transaction counts, response times and errors to an InfluxDB 1.x database while the run is active. Use it to watch a run on your own dashboard.

The example needs an InfluxDB 1.x server on port 8086 with a database `results`.

<!-- file: influxdb-reporter.yaml -->
```yaml
modules:
  influxdb-reporter:
    host: 127.0.0.1
    port: 8086
    database: results
    measurement: perf
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
reporting:
  - module: influxdb-reporter
    application: shop
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf influxdb-reporter.yaml
```

MiniPerf pings `/ping`, then posts line protocol points to `/write` under the measurement `perf`.

## Settings

Set these under `modules.influxdb-reporter`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `host` | string, `localhost` | Server. |
| `port` | integer, `8086` | 1 to 65535. |
| `https` | boolean, `false` | Use `true` for remote servers. |
| `database`, `measurement` | string, required | Target. |
| `username`, `password` | string, unset | HTTP Basic authentication. Keep them out of version control. |
| `application` | string, unset | Tag. The entry's `application` wins. |

The `reporting` entry also accepts:

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `sendData` | boolean, `true` | `false` skips the ping and all writes. |
| `percentiles` | boolean, `true` | Adds `pctN` fields at the consolidator's levels. Set `false` for data without a histogram. |

## Limits and errors

- Sends closed seconds every 30 seconds and the rest at the end. Late data rewrites its second.
- A failed connection or write fails the run. A request times out after 30 seconds.
- Missing response times, histograms or error details stop the report with an error.

## Related

- [Send results to InfluxDB](../../../../docs/influxdb-reporter.md): tags and fields.
