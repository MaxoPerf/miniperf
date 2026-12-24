# apiritif-ldjson reader: Apiritif iteration stream

Reads the `iterations.ldjson` of an Apiritif test that MiniPerf generated. Use it to keep each iteration, which the pytest XML of the same run loses.

Save the sample shown under "The file" as `iterations.ldjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: iterations.ldjson
    dataFormat: apiritif-ldjson
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`apiritif` executor](ref-executor-apiritif.html) writes `iterations.ldjson` for generated tests: `miniperf -n apiritif.yaml`. One JSON object per iteration with exactly `test_case`, `status`, `start_time` (seconds), `duration` (seconds) and `error_msg`.

```json
{"test_case":"test_requests","status":"PASSED","start_time":1797204352.8,"duration":0.083,"error_msg":null}
{"test_case":"test_requests","status":"FAILED","start_time":1797204352.9,"duration":0.004,"error_msg":"status 500"}
```

## What you get

- Each line is one case and one transaction, all labeled `test_generated::test_requests`.
- `FAILED` is a failed assertion, `BROKEN` has no verdict, `SKIPPED` adds no transaction.
- There are no per-request results, status codes, sizes or connect times.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `apiritif-ldjson`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. The file must end with a newline. A line can be up to 1 MiB. The tests use Apiritif 1.1.3 with pytest 8.3.4.

## Related

[`apiritif` executor](ref-executor-apiritif.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
