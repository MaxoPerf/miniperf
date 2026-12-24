# tsung-log reader: Tsung HTTP protocol dump

Reads the HTTP protocol dump that Tsung writes. Use it for per-request results, which the interval statistics in `tsung.log` do not have.

Save the sample shown under "The file" as `tsung.dump` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: tsung.dump
    dataFormat: tsung-log
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=request`. The sample gives 2 requests with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Set `dumptraffic="protocol"` on the `<tsung>` element. Tsung then writes `*.dump` files in its log directory: `tsung -f scenario.xml start`. Thirteen semicolon-separated fields per line: date in seconds, pid, id, method, host, URL, status, size, duration in milliseconds, transaction, match, error and tag.

```text
1796951198.292277;<0.175.0>;1;get;127.0.0.1;/ok;200;124;8.318;-;;;
1796951198.293158;<0.175.0>;1;get;127.0.0.1;/bad;503;141;0.775;-;;;
```

## What you get

- Each line is one request sample labeled with host and path, without the query string.
- A status of 400 or higher is an error. A line with a match or error value is unclassified.
- Sizes are read. Response bodies and assertions are absent.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `tsung-log`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file over 16 MiB is read in blocks, up to 4 GiB. An empty or truncated file is rejected. `tail` is not accepted. Every record must end with a newline, and a record can be up to 64 KiB. The tests use Tsung 1.8.0.

## Related

[`tsung` executor](ref-executor-tsung.html) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
