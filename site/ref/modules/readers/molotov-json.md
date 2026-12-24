# molotov-json reader: Molotov hook output

Reads the records that the MiniPerf Molotov hook writes. Use it to replay a Molotov run with both scenarios and HTTP requests.

Save the sample shown under "The file" as `samples.jsonl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl
    dataFormat: molotov-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`molotov` executor](ref-executor-molotov.html) writes `samples.jsonl` in its artifacts directory: `miniperf -n molotov.yaml`. One JSON object per line with `kind` `request`, `transaction`, `exchange` or `workers`.

```json
{"workerId":"28","kind":"request","label":"http://127.0.0.1:8787/ok","timestampMs":1797204353513,"elapsedMs":4.8,"outcome":"passed","code":"200","message":"OK"}
{"workerId":"28","kind":"transaction","label":"browse","timestampMs":1797204353513,"elapsedMs":9.1,"outcome":"failed_assertion","code":"AssertionError","message":"missing title"}
```

## What you get

- A `transaction` record is one transaction (a Molotov scenario). A `request` record is one request sample, labeled with its URL.
- Requests with a status of 400 or higher are errors. Transactions keep the Python exception name as their code.
- `workers` records set the active user count. `exchange` records add no sample, and their headers and bodies are not read.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `molotov-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A record can be up to 8 MiB. The tests use Molotov 2.6.

## Related

[`molotov` executor](ref-executor-molotov.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
