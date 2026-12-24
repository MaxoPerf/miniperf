# selenium-ldjson reader: Selenium journey transactions

Reads the `transactions.ldjson` of a Selenium journey that MiniPerf generated. Use it to replay the transaction timings of a browser run.

Save the sample shown under "The file" as `transactions.ldjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: transactions.ldjson
    dataFormat: selenium-ldjson
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`selenium` executor](ref-executor-selenium.html) writes `transactions.ldjson` for a generated journey: `miniperf -n selenium.yaml`. One JSON object per transaction with exactly `index` (0, 1, 2 and so on), `label`, `start`, `end`, `elapsed`, `assertion` and `error`. Times are in milliseconds.

```json
{"index":0,"label":"Browse","start":1736257100000,"end":1736257100055,"elapsed":55,"assertion":false,"error":null}
{"index":1,"label":"Buy","start":1736257100100,"end":1736257100155,"elapsed":55,"assertion":true,"error":"AssertionError"}
```

## What you get

- Each line is one case and one transaction named by `label`.
- `error: null` passes. An error with `assertion: true` is a failed assertion. Another error has no verdict.
- HTTP exchanges live in a separate file and are not read, so there are no status codes or sizes.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `selenium-ldjson`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. Lines must be complete and `index` must run without gaps. `COMBINED` is a reserved label.

## Related

[`selenium` executor](ref-executor-selenium.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
