# vegeta-json reader: Vegeta results as JSON lines

Reads the JSON that `vegeta encode` writes from binary attack results. Use it to gate a Vegeta attack on MiniPerf criteria.

Save the sample shown under "The file" as `results.jsonl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: results.jsonl
    dataFormat: vegeta-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=request`. The sample gives 2 requests with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Convert the retained Gob file first: `vegeta encode -to=json results.gob > results.jsonl`. One JSON object per request with `timestamp`, `latency` in nanoseconds, `code`, `error` and `url`.

```json
{"timestamp":"2026-03-04T11:00:00.123456789+01:00","latency":1234567,"code":200,"error":"","url":"http://127.0.0.1:8787/cart","method":"GET"}
{"timestamp":"2026-03-04T11:00:00.223456789+01:00","latency":2234567,"code":503,"error":"503 Service Unavailable","url":"http://127.0.0.1:8787/cart","method":"GET"}
```

## What you get

- Each line is one request sample labeled with its URL.
- A result passes with a status from 200 to 399 and no error. Anything else is an error: `HTTP <code>`, or `Network failure` for code 0.
- The native error text, headers and bodies are not read.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `vegeta-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A record can be up to 64 MiB in a file of 16 MiB or less, and up to 16 MiB in a larger one. The tests use Vegeta 12.13.0.

## Related

[`vegeta` executor](ref-executor-vegeta.html) · [Vegeta](../../../../docs/vegeta.md) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
