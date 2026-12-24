# testng-tsv reader: MiniPerf TestNG listener report

Reads the `testng-results.tsv` that the MiniPerf TestNG listener writes. Use it to replay TestNG runs, including Selenium with `runner: testng`.

Save the sample shown under "The file" as `testng-results.tsv` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: testng-results.tsv
    dataFormat: testng-tsv
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

The [`testng` executor](ref-executor-testng.html) saves `testng-*/testng-results.tsv` when the artifacts directory differs from the project directory: `miniperf -n testng.yaml`. Eight tab-separated fields per line: status, start (epoch ms), elapsed ms, method, class.method, assertion flag, message and stack trace. Names and texts are Base64. The last line is `complete`.

```text
passed	1705000000000	12	c2VydmU=	U2hvcC5zZXJ2ZQ==	false		
failed	1705000000020	4	c2V0dXA=	U2hvcC5zZXR1cA==	true		
complete
```

## What you get

- Each line is one case and, unless skipped, one transaction named after the method.
- `failed` with the assertion flag `true` is a failed assertion. Without it there is no verdict.
- The saved copy has empty message and trace fields.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `testng-tsv`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A file without the final `complete` line is rejected. MiniPerf tests its listener with TestNG 7.10.2.

## Related

[`testng` executor](ref-executor-testng.html) · [Replay a saved TestNG report](../../../guides/import-results.md#replay-a-saved-testng-report) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
