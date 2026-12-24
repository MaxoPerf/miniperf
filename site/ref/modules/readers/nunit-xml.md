# nunit-xml reader: NUnit 3 XML results

Reads the NUnit 3 result XML. Use it to apply criteria to NUnit console runs.

Save the sample shown under "The file" as `TestResult.xml` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: TestResult.xml
    dataFormat: nunit-xml
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The NUnit console writes it with `--result`: `nunit3-console Shop.Tests.dll --result=TestResult.xml`. A `test-run` document with `test-case` elements that have `fullname`, `result`, `start-time` with a time zone and `duration` in seconds.

```xml
<test-run id="0"><test-suite type="Assembly">
  <test-case fullname="Shop.Pays" result="Passed" start-time="2026-12-11 01:00:59Z" duration="0.25"/>
  <test-case fullname="Shop.Fails" result="Failed" start-time="2026-12-11 01:00:59Z" duration="1.5"><failure><message>Assert.That failed</message></failure></test-case></test-suite></test-run>
```

## What you get

- Each case is one case record named by `fullname` and, unless skipped or ignored, one transaction.
- A `Failed` case whose message or trace shows an assertion is a failed assertion. Other failures have no verdict.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `nunit-xml`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. Every case needs a zoned `start-time`. Documents with `DOCTYPE` or `ENTITY` declarations are rejected.

## Related

[`nunit` executor](ref-executor-nunit.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
