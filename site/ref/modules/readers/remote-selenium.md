# remote-selenium reader: remote Selenium case journal

Reads the case journal of a `remote-selenium` run together with its final JUnit report. Use it to replay what a remote worker finished.

Save the sample shown under "The file" as `cases.ndjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: cases.ndjson
    dataFormat: remote-selenium
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

The [`remote-selenium` executor](ref-executor-remote-selenium.html) writes `cases.ndjson` and `report.xml` side by side, from pytest (the Selenium delegate). Copy both before the worker is cleaned up: `miniperf -n remote-selenium.yaml`.

`cases.ndjson` has one JSON object per finished case: a JUnit `xml` suite and `concurrency`. The sibling `report.xml` is the final JUnit report. Save this as `report.xml` beside the journal:

```xml
<testsuites><testsuite timestamp="2026-01-01T10:00:00.400Z"><testcase classname="shop" name="browse" time="0.025"/></testsuite></testsuites>
```

This is `cases.ndjson`:

```json
{"xml":"<testsuite timestamp=\"2026-01-01T10:00:00.100Z\"><testcase classname=\"shop\" name=\"browse\" time=\"0.025\"/></testsuite>","concurrency":2}
```

## What you get

- Each journal line is one attempt. Cases that only the final report has are added.
- Each case is one case record and, unless skipped, one transaction. Journal times win over report times.
- A journal entry that the final report does not contain fails the whole import.
- Unlike `remote-pytest`, no concurrency is recorded.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `remote-selenium`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

Both files are limited to 16 MiB together, a journal line to 1 MiB and the result to 100,000 events. Links and growing files are rejected. The journal must be named `cases.ndjson`. With only `report.xml`, use [`junit-xml`](ref-reader-junit-xml.html).

## Related

[`remote-selenium` executor](ref-executor-remote-selenium.html) · [Replay completed remote cases](../../../../docs/native-reports.md#replay-completed-remote-cases) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
