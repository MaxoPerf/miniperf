# ab-tsv reader: ApacheBench gnuplot timings

Reads the tab-separated file that ApacheBench writes with `-g`. Use it to chart and gate the timings of an `ab` run you already made.

Save the sample shown under "The file" as `samples.tsv` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.tsv
    dataFormat: ab-tsv  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 0 failed. The replay runs no load tool and sends no traffic.

## The file

ApacheBench writes it with `-g`: `ab -g samples.tsv -n 100 http://127.0.0.1:8787/`. A header line, then one tab-separated row per request. The reader uses `seconds` (Unix start time), `ctime` (connect), `ttime` (total) and `wait` (first byte), with times in milliseconds.

```text
starttime	seconds	ctime	dtime	ttime	wait
ignored	1700000000	10	20	30	19
ignored	1700000001	11	34	45	30
```

## What you get

- Each row is one transaction labeled `N/A`, with elapsed, connect and latency times.
- No row passes or fails. The file has no HTTP status, so every timing is unclassified.
- The file has no request labels and no byte counts.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `ab-tsv`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | A second file with the failures, such as a JTL error log. Its failures add error details, its passes are ignored. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. A failure criterion cannot fail on this file. Gate on timing only. ApacheBench 2.3 is the version the native tests use.

## Related

[`ab` executor](ref-executor-ab.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
