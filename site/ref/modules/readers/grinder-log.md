# grinder-log reader: The Grinder data log

Reads the `-data.log` that one Grinder worker process writes. Use it to report a Grinder run in MiniPerf.

Save the sample shown under "The file" as `agent-0-data.log` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: agent-0-data.log
    dataFormat: grinder-log
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Each Grinder worker writes `<worker>-data.log` in its log directory: `java net.grinder.Grinder grinder.properties`. Comma-separated rows after a header that must have `Test`, `Start time (ms since Epoch)`, `Test time` and `Errors`.

```text
Thread, Run, Test, Start time (ms since Epoch), Test time, Errors, HTTP response code, HTTP response length, HTTP response errors
0, 0, 1, 1797203384707, 41, 0, 200, 5, 0
0, 0, 2, 1797203384778, 3, 0, 503, 5, 1
```

## What you get

- Each row is one transaction labeled `Test N` after its test number. A replay does not read test names from other logs.
- An HTTP error with status 400 or higher is an error with that code. Another nonzero `Errors` value is unclassified.
- HTTP columns (status, size, connect and first-byte time) are read when the status is not zero.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `grinder-log`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A row can be up to 64 KiB. A file with only a header is rejected. The tests use The Grinder 3.11.

## Related

[`grinder` executor](ref-executor-grinder.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
