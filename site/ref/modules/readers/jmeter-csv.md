# jmeter-csv reader: JMeter CSV JTL results

Reads a JMeter CSV results file (JTL). Use it to apply MiniPerf criteria and reports to a JMeter run.

Save the sample shown under "The file" as `samples.jtl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jtl
    dataFormat: jmeter-csv  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

JMeter writes it with `-l`: `jmeter -n -t plan.jmx -l samples.jtl`. A header row, then one row per sample. `timeStamp` (epoch milliseconds), `elapsed` and `label` are required.

```text
timeStamp,elapsed,label,responseCode,success,responseMessage
1700000001000,30,Browse,200,true,OK
1700000002000,45,Pay,503,false,Unavailable
```

## What you get

- Each row is one transaction named by `label`.
- `success=true` passes. `success=false` with a `failureMessage` is a failed assertion, otherwise an error with `responseCode`. A row without `success` is unclassified.
- `bytes`, `Latency`, `Connect` and `allThreads` (active users) are read when present. `Hostname` keeps the user counts of several hosts apart.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `jmeter-csv`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | A second file with the failures, such as a JTL error log. Its failures add error details, its passes are ignored. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. Columns that `jmeter.save.saveservice` leaves out cannot be recovered. Without `failureMessage`, a failed assertion looks like an error. The native tests use JMeter 5.6.3.

## Related

[`jmeter` executor](ref-executor-jmeter.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
