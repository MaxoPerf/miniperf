# playwright-json reader: Playwright Test JSON report

Reads the JSON reporter output of Playwright Test. Use it to apply criteria to test and step timings.

Save the sample shown under "The file" as `playwright.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: playwright.json
    dataFormat: playwright-json
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 1 transaction with 0 failed. The replay runs no load tool and sends no traffic.

## The file

Playwright writes it with the `json` reporter: `npx playwright test --reporter=json > playwright.json`. A report with nested `suites`, `specs`, `tests` and `results`. Each result needs `startTime` with a time zone.

```json
{"suites":[{"title":"cart.spec.js","specs":[{"title":"add to cart","tests":[{"expectedStatus":"passed","status":"expected",
 "results":[{"status":"passed","duration":8,"startTime":"2026-12-13T23:09:12.381Z","steps":[{"title":"verify","duration":4}],"attachments":[]}]}]}]}]}
```

## What you get

- The last attempt of each test is one case and, unless skipped, one transaction.
- Each recorded step is one step sample. Earlier retry attempts are not counted.
- A failed expectation is a failed assertion. A timeout or interruption has no verdict. Attachment files are never opened.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `playwright-json`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 16 MiB and 100,000 events. It must be a regular file, not a link. An empty or incomplete file is rejected. `tail` is not accepted. A report with suite errors in `errors` is rejected. The tests use a Playwright 1.59 report.

## Related

[`playwright` executor](ref-executor-playwright.html) · [`remote-playwright` reader](ref-reader-remote-playwright.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
