# jmeter-xml reader: JMeter XML JTL results

Reads a JMeter XML results file (JTL). Use it when you saved XML to keep assertion messages or failed response bodies.

Save the sample shown under "The file" as `samples.jtl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jtl
    dataFormat: jmeter-xml  # optional: detected from the content
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

JMeter writes it when the save format is `xml`: `jmeter -n -t plan.jmx -l samples.jtl -Jjmeter.save.saveservice.output_format=xml`. A `<testResults>` document with one `httpSample` or `sample` element per sample. `t` is elapsed time, `ts` the epoch timestamp, `lb` the label, `s` success and `rc` the response code.

```xml
<testResults><httpSample t="30" ts="1700000001000" s="true" lb="Browse" rc="200" rm="OK"/><httpSample t="45" ts="1700000002000" s="false" lb="Pay" rc="503" rm="Unavailable"/></testResults>
```

## What you get

- Each sample is one transaction named by `lb`.
- `s="false"` with a failed assertion is a failed assertion, otherwise an error with `rc` and the message.
- Saved request and response data of failed samples is kept as evidence while `captureErrorBodies` is on. Treat the results as sensitive.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `jmeter-xml`; detected from the content | Set it to reject a file of another kind. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. With `dataFormat`, each match, up to 64, is a separate worker, in name order. Without it, only the last match is read. With `tail` or `errorsFile`, only the last match is read. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `errorsFile` | path; unset | A second file with the failures, such as a JTL error log. Its failures add error details, its passes are ignored. |
| `settings.captureErrorBodies` | boolean, default on | Keep request and response evidence of failures. |
| `tail` | boolean, default `false` | Follow a file that is still being written. With a pattern, follow the last match. |
| `waitForFile`, `resultsTimeout` | duration, default `1s` each | With `tail`: wait this long for the first data, and finish after this long without new data. |

## Limits and errors

One file is read incrementally, with records up to 8 MiB. In a manifest, these formats share 4 GiB of input and 10,000,000 events. A file without the closing `</testResults>` tag imports with a warning, and later samples may be missing. In a manifest it is an error. Attributes that `jmeter.save.saveservice` leaves out cannot be recovered. The native tests use JMeter 5.6.3.

## Related

[`jmeter` executor](ref-executor-jmeter.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
