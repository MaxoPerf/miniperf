# robot-xml reader: Robot Framework output.xml

Reads the `output.xml` of Robot Framework. Use it to apply criteria to test and keyword timings.

Save the sample shown under "The file" as `output.xml` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: output.xml
    dataFormat: robot-xml
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

Robot writes it to the output directory: `robot --outputdir out suite.robot`. A `<robot>` document with suites, tests, keywords and `status` elements that carry the status and times.

```xml
<robot schemaversion="5"><suite name="Books"><test name="Browse">
  <status status="PASS" start="2026-03-08T02:30:00+01:00" elapsed="0.050"/></test></suite></robot>
```

## What you get

- Each test is one case and, unless skipped, one transaction.
- Each timed keyword is one step sample.
- A failed status without a recognized assertion has no verdict.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `robot-xml`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. Times without an offset need the `TZ` variable set to the zone of the machine that ran Robot, for example `TZ=UTC`. A reused output path keeps only the last iteration. The tests use a Robot Framework 7.2.2 report.

## Related

[`robot` executor](ref-executor-robot.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
