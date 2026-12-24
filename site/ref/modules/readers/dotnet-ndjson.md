# dotnet-ndjson reader: NUnit and xUnit host events

Reads the `case-events.ndjson` that the MiniPerf .NET load host writes. Use it to keep workers, iterations and admission times that TRX does not record.

Save the sample shown under "The file" as `case-events.ndjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: case-events.ndjson
    dataFormat: dotnet-ndjson
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`nunit` executor](ref-executor-nunit.html) and [`xunit` executor](ref-executor-xunit.html) write it when MiniPerf runs the assembly in its own host: `miniperf -n nunit.yaml`. One JSON object per case with `workerId`, `timestampMs`, `startTimeMs`, `label`, `elapsedMs` and `status`, plus failure fields.

```json
{"workerId":"worker_2","workerAdmittedAtMs":1796997536913,"iteration":2,"timestampMs":1796997537091,"startTimeMs":1796997537026,"label":"Fixture::Witness","elapsedMs":131.4,"status":"passed"}
{"workerId":"worker_2","workerAdmittedAtMs":1796997536913,"iteration":2,"timestampMs":1796997537092,"startTimeMs":null,"label":"Fixture::Failure","elapsedMs":55.7,"status":"failed","failureKind":"assertion","message":"Expected 2"}
```

## What you get

- Each line is one case and, unless skipped, one transaction.
- A failure of kind `assertion` is a failed assertion. Without a kind there is no verdict.
- The file does not say which framework wrote it. There are no HTTP metrics.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `dotnet-ndjson`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. The file must end with a newline. A line can be up to 1 MiB. The host targets .NET 8 with NUnit 4.1 or later, or xUnit 2.7 runner APIs.

## Related

[`nunit` executor](ref-executor-nunit.html) · [.NET load tests](../../../../docs/dotnet-load.md) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
