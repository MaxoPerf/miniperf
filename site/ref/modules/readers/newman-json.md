# newman-json reader: Newman JSON reporter

Reads the JSON report of a Newman run. Use it to apply criteria to a Postman collection run.

Save the sample shown under "The file" as `native.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: native.json
    dataFormat: newman-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

Newman writes it with: `newman run collection.json -r json --reporter-json-export native.json`. One object with `run.timings`, `run.executions` (one per request, with response and assertions) and `run.failures`.

```json
{"run":{"error":null,"timings":{"started":1797204305980,"completed":1797204306160},
 "executions":[{"item":{"name":"browse"},"response":{"code":200,"responseTime":27,"responseSize":18},"assertions":[{"assertion":"ok"}]}],"failures":[]}}
```

## What you get

- Each execution is one case and one transaction named after the item, with status code, time and size.
- A failed assertion is a failed assertion. A script or request error that is not an assertion has no verdict.
- The stock report has no per-request start time, so requests take the run start. Scripts, URLs, headers and bodies are not read.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `newman-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. The totals in `run.stats` and the `failures` list must match the executions, and `run.error` must be null. The tests use a Newman 6.2.1 report.

## Related

[`newman` executor](ref-executor-newman.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
