# locust-requests reader: Locust request records

Reads the request records that the MiniPerf Locust listener writes to `samples.jsonl`. Use it to replay a local Locust run request by request.

Save the sample shown under "The file" as `samples.jsonl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl
    dataFormat: locust-requests
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=request`. The sample gives 2 requests with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`locust` executor](ref-executor-locust.html) writes `samples.jsonl` in its artifacts directory: `miniperf -n locust.yaml`. One JSON object per line. A `request` record has `label`, `timestampMs`, `elapsedMs`, `outcome`, `code` and `message`. `size`, `users` and `status` are optional.

```json
{"kind":"request","label":"Browse","timestampMs":1711000000000,"elapsedMs":6.25,"outcome":"passed","code":"200","message":"","status":200}
{"kind":"request","label":"Browse","timestampMs":1711000000100,"elapsedMs":8,"outcome":"failed_assertion","code":"500","message":"Missing title","status":200}
```

## What you get

- Each `request` record is one request sample. `exchange` records add no sample.
- `outcome` is `passed`, `failed_assertion` or `failed_error_code`, with `code` and `message` on failures.
- The Locust summary and CSV exports have no individual timings and are not this format.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `locust-requests`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A record can be up to 8 MiB. The native tests use Locust 2.47.0.

## Related

[`locust` executor](ref-executor-locust.html) · [`locust-workers` reader](ref-reader-locust-workers.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
