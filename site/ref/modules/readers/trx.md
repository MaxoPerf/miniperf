# trx reader: .NET TRX test results

Reads a TRX file from `dotnet test` or VSTest. Use it to apply criteria to .NET test results.

Save the sample shown under "The file" as `results.trx` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: results.trx
    dataFormat: trx
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

The `trx` logger writes it: `dotnet test --logger "trx;LogFileName=results.trx"`. A `TestRun` document with flat `UnitTestResult` entries under `Results`, each with `testName`, `outcome`, `startTime` and `duration`.

```xml
<TestRun xmlns="http://microsoft.com/schemas/VisualStudio/TeamTest/2010"><Results>
  <UnitTestResult testName="Pass" outcome="Passed" startTime="2026-12-11T01:00:59.823+00:00" duration="00:00:00.0003450"/></Results></TestRun>
```

## What you get

- Each result is one case and, unless `NotExecuted`, one transaction. With test definitions the label is `class::test`.
- `Failed` with an assertion in the error text is a failed assertion. Other failures, errors and timeouts have no verdict.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `trx`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. Data-driven results nested in `InnerResults`, repeated execution ids and totals that do not match are rejected. The tests use a TRX file from .NET 8.

## Related

[`nunit` executor](ref-executor-nunit.html) · [`xunit` executor](ref-executor-xunit.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
