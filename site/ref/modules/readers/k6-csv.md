# k6-csv reader: k6 CSV output

Reads the CSV that k6 writes with `--out csv`. Use it when your pipeline already keeps k6 results as CSV.

Save the sample shown under "The file" as `samples.csv` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.csv
    dataFormat: k6-csv  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

k6 writes it with `--out`: `k6 run --out csv=samples.csv script.js`. A header with `metric_name`, `timestamp` (Unix seconds), `metric_value` and tag columns such as `name`, `status` and `expected_response`.

```text
metric_name,timestamp,metric_value,name,status,expected_response,extra_tags
http_req_duration,1700000001,30,Browse,200,true,
http_reqs,1700000001,1,Browse,200,true,
http_req_duration,1700000002,45,Pay,503,false,
http_reqs,1700000002,1,Pay,503,false,
```

## What you get

- Each `http_reqs` row counts one transaction named by `name`, or `url`. The `http_req_duration` row with the same timestamp and tags gives its time. Without `http_reqs` rows the file has no measurements.
- An `error` value or `expected_response=false` is an error with the `status` value. `true` passes. Without either, the sample is unclassified.
- Metrics that you filtered out of the k6 output, and response bodies, are absent.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `k6-csv`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | A second file with the failures, such as a JTL error log. Its failures add error details, its passes are ignored. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. Keep the native header. Timestamps have one-second precision. The native tests use k6 0.54.0.

## Related

[`k6` executor](ref-executor-k6.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
