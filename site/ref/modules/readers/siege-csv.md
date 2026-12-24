# siege-csv reader: Siege verbose CSV

Reads the timestamped verbose CSV that Siege prints. Use it to report a Siege run in MiniPerf.

Save the sample shown under "The file" as `stdout.log` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: stdout.log
    dataFormat: siege-csv
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Capture the standard output of Siege, in UTC: `TZ=UTC siege -v --csv --timestamp -r 10 http://127.0.0.1:8787/ > stdout.log`. One line per request: display id, protocol, status, seconds, bytes, URL, sequence and date. Color codes are ignored.

```text
0,HTTP/1.1,200,  0.05,     23,http://127.0.0.1:8787/ok,0,2026-12-11 15:42:45
0,HTTP/1.1,503,  0.19,     23,http://127.0.0.1:8787/bad,1,2026-12-11 15:42:45
```

## What you get

- Each line is one transaction labeled with the URL without its query string.
- A status of 400 or higher is an error. Other statuses pass.
- Times have a resolution of 10 ms. Dates have no time zone and are read as UTC.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `siege-csv`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. A record can be up to 64 KiB. Any other line, such as a Siege summary, fails the import. The file has no active user count. The tests use Siege 4.1.6.

## Related

[`siege` executor](ref-executor-siege.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
