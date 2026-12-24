# xunit-xml reader: xUnit.net v2 XML results

Reads the xUnit.net v2 XML format. Use it to apply criteria to xUnit results.

Save the sample shown under "The file" as `xunit.xml` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: xunit.xml
    dataFormat: xunit-xml
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

With the xUnit XML test logger package in the project: `dotnet test --logger "xunit;LogFilePath=xunit.xml"`. An `assemblies` document. Each `assembly` has `run-date` and `run-time` with a zone (or `timestamp`), and `test` elements have `name`, `result` and `time` in seconds.

```xml
<assemblies><assembly name="shop.dll" run-date="2026-12-11" run-time="01:00:59Z"><collection>
  <test name="Shop.Pays" result="Pass" time="0.5"/>
  <test name="Shop.Fails" result="Fail" time="0.1"><failure exception-type="Xunit.Sdk.EqualException"><message>Assert.Equal() Failure</message></failure></test></collection></assembly></assemblies>
```

## What you get

- Each test is one case and, unless skipped, one transaction.
- An xUnit or assertion exception is a failed assertion. Other failures have no verdict.
- All cases take the start time of their assembly.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `xunit-xml`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. A missing zoned assembly time, or a `DOCTYPE` declaration, rejects the file.

## Related

[`xunit` executor](ref-executor-xunit.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
