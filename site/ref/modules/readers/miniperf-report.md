# External report reader (miniperf-report)

Reads the portable JSON report that `miniperf project report` writes. Use it to evaluate a report that someone shared without their raw results.

Put a `report.json` from your own run next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: report.json
    dataFormat: miniperf-report
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. A sample run gives 4 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

MiniPerf writes it from a results directory: `miniperf project report first --output report.json`. One JSON object with `schemaVersion` 1, 2 or 3, `buckets` of counts per second with a timing histogram, and a `contentSha256` digest of the content.

## What you get

- Each bucket becomes aggregated rows per second, label and outcome.
- Labels are the digests stored in the report. Names were never in it.
- Failure counts are kept, without messages. Counts, outcomes and percentiles are exact, spread is approximate.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `miniperf-report`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1, 2 or 3; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. A changed report fails the digest check. Edit nothing by hand. In a manifest, aggregate shards share a limit of 100,000 events.

## Related

[Prepare a report without sending traffic](../../../guides/exchange.md#prepare-a-report-without-sending-test-traffic) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
