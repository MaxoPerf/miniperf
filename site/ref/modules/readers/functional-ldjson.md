# functional-ldjson reader: functional case records

Reads case records in the line format of the functional executors and Apiritif-style tools. Use it for suites that write one JSON record per case.

Save the sample shown under "The file" as `cases.ldjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: cases.ldjson
    dataFormat: functional-ldjson
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

A functional run or your own tool writes one record per finished case: One JSON object per line. `test_case`, `test_suite`, `status` (`PASSED`, `FAILED`, `BROKEN`, `SKIPPED`), `start_time` and `duration` in seconds are required.

```json
{"test_case":"test_01_open_cart","test_suite":"Shop","status":"PASSED","start_time":1700000000.75,"duration":0.125}
{"test_case":"checkout","test_suite":"Shop","status":"FAILED","start_time":1700000002,"duration":0.125,"error_msg":"failed check"}
```

## What you get

- In a load run each record is one transaction. A leading `test_N_` is removed from the name, and `SKIPPED` is dropped.
- `FAILED` is a failed assertion and `BROKEN` is an error.
- In a functional run each record is a case, and nested `subsamples` transactions are kept. Saved request and response bodies are kept as evidence while `captureErrorBodies` is on.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `functional-ldjson`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `settings.captureErrorBodies` | boolean, default on | Keep request and response evidence of failures. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. `errorsFile` is not accepted. A case tree can be 64 levels deep with 10,000 nodes. Saved bodies are limited to 1,500 files and 64 MiB. Treat the results as sensitive.

## Related

[Functional replay example](../../../../examples/functional-replay) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
