# k6-json reader: k6 JSON point stream

Reads the JSON lines that k6 writes with `--out json`. Use it to evaluate a k6 run without k6 or the original target.

Save the sample shown under "The file" as `points.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: points.json
    dataFormat: k6-json  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

k6 writes it with `--out`: `k6 run --out json=points.json script.js`. One JSON object per line, of type `Metric` or `Point`. The reader counts the `http_req_duration` points.

```json
{"type":"Point","metric":"http_req_duration","data":{"time":"2023-11-14T22:13:21Z","value":30,"tags":{"name":"Browse","status":"200","expected_response":"true"}}}
{"type":"Point","metric":"http_req_duration","data":{"time":"2023-11-14T22:13:22Z","value":45,"tags":{"name":"Pay","status":"503","expected_response":"false"}}}
```

## What you get

- Each `http_req_duration` point is one transaction named by the `name` tag, or `url`. `http_reqs` points never add a second sample.
- An `error` tag or `expected_response: "false"` is an error with the `status` tag. `"true"` passes. Without either, the sample is unclassified.
- Standalone `checks` points do not say which request they checked. Response bodies are absent.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `k6-json`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. Use one file per load generator. The file holds no native threshold verdict or exit code. The criteria you give now decide the result. `errorsFile` is not accepted. The native tests use k6 0.54.0.

## Related

[`k6` executor](ref-executor-k6.html) · [Replay native k6 JSON](../../../../docs/native-reports.md#replay-native-k6-json) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
