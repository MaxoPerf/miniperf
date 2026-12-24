# manifest-v1 reader: merge reports of several workers

Reads a small JSON index that lists the reports of up to 64 workers and merges them into one result. Use it for distributed runs, split files or mixed tools.

Save the sample shown under "The file" as `workers.json` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: workers.json
    dataFormat: manifest-v1
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 0 failed. The replay runs no load tool and sends no traffic.

## The file

You write the index next to the reports. Each entry names a `worker` and one `file`, a `files` list or a `pattern`.

`version: 1`, an optional default `format` and `shards`. Each shard can set its own `format` and an `offsetMs` clock correction. Save these lines as `east.jtl` beside the index, and copy the file to `west.jtl`:

```text
timeStamp,elapsed,label,responseCode,success
1700000000000,40,Checkout,200,true
```

This is `workers.json`:

```json
{"version":1,"format":"jmeter-csv","shards":[
  {"worker":"east","file":"east.jtl"},
  {"worker":"west","file":"west.jtl","offsetMs":200}]}
```

## What you get

- Each shard is read by the reader of its format, which decides what becomes a transaction, request or error. Events are sorted by corrected time and carry the worker name.
- Equal files under two workers count twice unless `duplicates: skip` is set.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `manifest-v1`, required | The file name does not select a reader. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |
| `duplicates` | `keep` or `skip`, default `keep` (a directory defaults to `skip`) | Skip a report that repeats another, or the start of another. |
| `shards[].worker`, `file` or `files` or `pattern` | required | A unique name of up to 64 letters, digits, `.`, `_`, `-`, and one source relative to the index. |
| `shards[].offsetMs` | integer, default 0 | Added to every time, up to one day either way. |

## Limits and errors

The index can be up to 256 KiB, with 256 file parts in all and 10,000,000 events (100,000 for aggregate formats). JMeter, k6, ab, Gatling text and functional LDJSON shards share 4 GiB of input. All others share 16 MiB. `MINIPERF_MANIFEST_MAX_EVENTS` and `MINIPERF_MANIFEST_MEMORY_EVENTS` lower the event bounds. A manifest cannot contain another manifest. Keep `locust-workers`, `miniperf-ldjson` and `miniperf-report` shards apart from sample formats, with whole-second offsets. One bad shard stops the import before anything is published.

## Related

[Combine results from several files](../../../guides/merge-results.md) · [Merge completed worker reports](../../../../docs/native-reports.md#merge-completed-worker-reports) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
