# junit-xml reader: JUnit XML reports

Reads a JUnit XML report from pytest, WebdriverIO, JUnit and many other test runners. Use it to apply criteria to test results.

Save the sample shown under "The file" as `junit.xml` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: junit.xml
    dataFormat: junit-xml
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

For example, pytest writes it with `--junitxml`: `pytest --junitxml=junit.xml`. A `testsuite` or `testsuites` root with `testcase` elements. Every case, or a suite around it, needs a `timestamp` with a time zone. `time` is in seconds.

```xml
<testsuite name="Shop" timestamp="2023-11-14T22:13:20Z">
  <testcase name="Browse" classname="Shop" time="0.030"/>
  <testcase name="Pay" classname="Shop" time="0.045"><failure type="AssertionError" message="expected paid"/></testcase></testsuite>
```

## What you get

- Each case is one case record, labeled `classname::name`, and one transaction unless it is skipped.
- A `failure` that mentions an assertion is a failed assertion. Another `failure` and every `error` have no verdict.
- There are no HTTP metrics.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `junit-xml`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. A report without zoned timestamps is rejected. Old pytest releases and many Java tools write local times. Documents with `DOCTYPE` or `ENTITY` declarations, and several root suites, are rejected. The tests use pytest 9.

## Related

[`pytest` executor](ref-executor-pytest.html) · [`junit` executor](ref-executor-junit.html) · [JUnit import example](../../../guides/import-results.md) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
