# mocha-json reader: Mocha JSON reporter

Reads the report of the stock Mocha `json` reporter. Use it to apply criteria to a Mocha suite.

Save the sample shown under "The file" as `native.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: native.json
    dataFormat: mocha-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Mocha writes it with: `mocha --reporter json --reporter-option output=native.json`. One object with `stats` (including `start`) and the `tests`, `passes`, `pending` and `failures` arrays, which must agree.

```json
{"stats":{"start":"2026-12-13T23:25:23.940Z","tests":2,"passes":1,"pending":0,"failures":1},
 "tests":[{"fullTitle":"shop browse","duration":3,"err":{}},{"fullTitle":"shop pay","duration":4,"err":{"name":"AssertionError","message":"1 == 2"}}],
 "passes":[{"fullTitle":"shop browse","duration":3,"err":{}}],"pending":[],"failures":[{"fullTitle":"shop pay","duration":4,"err":{"name":"AssertionError","message":"1 == 2"}}]}
```

## What you get

- Each test is one case and, unless pending, one transaction named by `fullTitle`.
- An `AssertionError` is a failed assertion. Another error has no verdict.
- Every case takes the start time of the suite.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `mocha-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. A failed hook without a matching test, or arrays that disagree with `stats`, rejects the report. The tests use a Mocha 11.8.0 report.

## Related

[`mocha` executor](ref-executor-mocha.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
