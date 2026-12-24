# KPI row reader (miniperf-ldjson)

Reads the `maxoperf-kpis.ldjson` rows of an earlier run. Use it to evaluate new criteria on a MiniPerf run without running it again.

Copy `first/maxoperf-kpis.ldjson` next to the replay file.

```yaml
execution:
  - executor: external-results-loader
    dataFile: maxoperf-kpis.ldjson
    dataFormat: miniperf-ldjson  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The inspect output shows the rows of the earlier run. The replay runs no load tool and sends no traffic.

## The file

Every run writes it in the artifacts directory: `miniperf -n -o settings.artifactsDir=first test.yaml`. One JSON object per line with `source_kind` `kpi` (or `error` in `maxoperf-errors.ldjson`), a second-resolution `timestamp`, label, outcome, counts and a response time histogram. Do not write it by hand.

## What you get

- Each row is added as aggregated data with its label, kind, outcome, counts and histogram. Individual samples do not exist.
- To include the error rows, set `errorsFile: maxoperf-errors.ldjson`. An error file must not contain KPI rows.
- Untimed markers are read from the sidecar next to the input file.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `miniperf-ldjson`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | The matching `maxoperf-errors.ldjson`. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. Rows are checked against the KPI and error schemas, and one invalid row fails the import. In a manifest, aggregate shards share a limit of 100,000 events.

## Related

[Results reference](../../results.md) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
