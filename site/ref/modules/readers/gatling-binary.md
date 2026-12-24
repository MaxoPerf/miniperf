# gatling-binary reader: Gatling 3.13 and 3.14 simulation.log

Reads the binary `simulation.log` of Gatling 3.13 and 3.14. Use `gatling-text` for older releases.

Put a `simulation.log` from your own run next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: simulation.log
    dataFormat: gatling-binary
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=request`. A sample run gives 4 requests with 2 failed. The replay runs no load tool and sends no traffic.

## The file

Gatling writes `results/<run>/simulation.log`, for example with its bundle script: `gatling.sh`. A binary file, so there is no text sample. Copy it unchanged after the simulation ends.

## What you get

- Each request record is one request sample with its label, groups and duration. It is not a transaction.
- A KO message from a failed check is a failed assertion, otherwise an error. A check renamed with `.name(...)` counts as an error.
- With `gatlingGroups: transactions`, outer groups are counted as transactions instead.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `gatling-binary`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `gatlingGroups` | `requests` or `transactions`, default `requests` | Choose what to count when the simulation uses groups. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. The log has no response codes, sizes or connect times. For binary UTF-16 text, replay on a host with the same byte order as the writer. The tests use Gatling 3.13.5 and 3.14.3.

## Related

[`gatling` executor](ref-executor-gatling.html) · [`gatling-text` reader](ref-reader-gatling-text.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
