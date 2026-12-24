# remote-playwright reader: remote Playwright case journal

Reads the case journal of a `remote-playwright` run together with its final JSON report. Use it to replay what a remote worker finished.

Save the sample shown under "The file" as `cases.ndjson` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: cases.ndjson
    dataFormat: remote-playwright
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

The [`remote-playwright` executor](ref-executor-remote-playwright.html) writes `cases.ndjson` and `report.json` side by side. Copy both before the worker is cleaned up: `miniperf -n remote-playwright.yaml`.

`cases.ndjson` has one small Playwright report per finished test. The sibling `report.json` is the final JSON report. To try it, save this as `report.json`:

```json
{"suites":[{"specs":[{"title":"add to cart","tests":[{"expectedStatus":"passed","results":[{"status":"passed","duration":8,"startTime":"2026-12-13T23:09:12.381Z","steps":[],"attachments":[]}]}]}]}]}
```

This is `cases.ndjson`:

```json
{"suites":[{"specs":[{"title":"add to cart","tests":[{"expectedStatus":"passed","results":[{"status":"passed","duration":8,"startTime":"2026-12-13T23:09:12.381Z","steps":[],"attachments":[]}]}]}]}]}
```

## What you get

- Each journal line is one attempt. Cases that only the final report has are added.
- Each case is one case record and, unless skipped, one transaction. Journal times win over report times.
- A journal entry that the final report does not contain fails the whole import. Recorded steps become step samples.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `remote-playwright`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `reportGranularity` | `auto`, `test`, `step` or `step-leaf`; unset | Set it on the scenario as the original run did. Step choices need recorded step data. |
| `reportExcludePrefix` | string; unset | The prefix the original run excluded, on the scenario. |

## Limits and errors

Both files are limited to 16 MiB together, a journal line to 1 MiB and the result to 100,000 events. Links and growing files are rejected. With only `report.json`, use [`playwright-json`](ref-reader-playwright-json.html).

## Related

[`remote-playwright` executor](ref-executor-remote-playwright.html) · [Replay completed remote cases](../../../../docs/native-reports.md#replay-completed-remote-cases) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
