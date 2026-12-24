# Portable capture reader (miniperf-capture)

Reads the portable capture file that a journey, an SDK producer or your own command writes. Use it to import results from any tool without a plugin.

Save the sample shown under "The file" as `capture.ndjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: capture.ndjson
    dataFormat: miniperf-capture
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Your tool writes a header line and one JSON object per sample: The header is `{"format":"miniperf-capture","version":1}`. Each sample needs `timestamp` (epoch ms), `sampleKind` (`transaction`, `step` or `request`), `label`, `outcome` and `elapsedMs`.

```json
{"format":"miniperf-capture","version":1}
{"timestamp":1760000000000,"sampleKind":"transaction","label":"checkout","outcome":"passed","elapsedMs":10}
{"timestamp":1760000000000,"sampleKind":"transaction","label":"checkout","outcome":"failed_assertion","elapsedMs":90,"error":{"code":"","message":"price mismatch"}}
```

## What you get

- Each line is one sample of its `sampleKind`. A `step` also needs `stepLabel`.
- `outcome` is `passed`, `failed_error_code` or `failed_assertion`. Failures can carry `error.code` and `error.message`.
- Optional: `responseCode`, `bytes`, `connectMs`, `latencyMs`. Unknown fields are rejected.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `miniperf-capture`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. The file must end with a newline. `label` and `stepLabel` can have up to 256 characters and `error.message` up to 4096.

## Related

[Schemas](../../../../docs/schemas.md) · [Import results](../../../guides/import-results.md) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
