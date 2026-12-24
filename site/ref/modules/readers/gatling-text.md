# gatling-text reader: Gatling text simulation.log

Reads the tab-separated `simulation.log` of Gatling releases that write text, up to 3.12. Use `gatling-binary` for 3.13 and 3.14.

Save the sample shown under "The file" as `simulation.log` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: simulation.log
    dataFormat: gatling-text  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Gatling writes `results/<run>/simulation.log`, for example with its bundle script: `gatling.sh`. Tab-separated records: one `RUN` line with the Gatling version, then `REQUEST`, `GROUP`, `USER` and `ERROR` records.

```text
RUN	fixture		fixture	1700000000000	 	3.5.1
REQUEST		Browse	1700000000000	1700000000030	OK	
REQUEST		Pay	1700000001000	1700000001045	KO	status found 503
```

## What you get

- Each `REQUEST` record is one transaction with its label, group names and duration.
- A `KO` from a failed find or count check is a failed assertion, otherwise an error. A status code named in the message is kept.
- With `gatlingGroups: transactions`, each outer `GROUP` record is one transaction and its requests are not counted.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `gatling-text`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | A second file with the failures, such as a JTL error log. Its failures add error details, its passes are ignored. |
| `gatlingGroups` | `requests` or `transactions`, default `requests` | Choose what to count when the simulation uses groups. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. The log has no response sizes. Gatling 3.10 logs give no connect time. With `gatlingGroups: transactions`, a group with failures and no outer summary fails the import. Older 2.x and 3.x text logs are accepted. The documented range is 3.3 to 3.12, and the native tests run 3.9.5.

## Related

[`gatling` executor](ref-executor-gatling.html) · [`gatling-binary` reader](ref-reader-gatling-binary.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
