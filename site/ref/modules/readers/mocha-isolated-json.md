# mocha-isolated-json reader: one isolated Mocha case

Reads the result file of a single Mocha case that MiniPerf ran in isolation. Stock Mocha does not write this format.

Save the sample shown under "The file" as `case.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: case.json
    dataFormat: mocha-isolated-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The isolation reporter of the [`mocha` executor](ref-executor-mocha.html) writes it during `miniperf -n mocha.yaml`. Use it when you kept a copy. For a whole suite report use [`mocha-json`](ref-reader-mocha-json.html).

The file is one object with `caseId` (64 hex characters), `failures` and `sample` (`label`, `status`, `timestampMs`, `elapsedMs`, and for failures `failureKind`, `message`, `stacktrace`).

```json
{"caseId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","failures":1,
 "sample":{"label":"shop pay","status":"failed","failureKind":"assertion","timestampMs":1797204353000,"elapsedMs":1.3,"message":"1 == 2"}}
```

## What you get

- The file is one case and, unless skipped, one transaction with its own start time.
- `failureKind: assertion` is a failed assertion. `unknown` has no verdict.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `mocha-isolated-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. `failures`, `status` and the failure fields must agree.

## Related

[`mocha` executor](ref-executor-mocha.html) · [`mocha-json` reader](ref-reader-mocha-json.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
