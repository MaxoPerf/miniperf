# locust-workers reader: Locust master statistics

Reads the worker statistics that a MiniPerf Locust master writes to `samples.jsonl`. Use it for distributed Locust runs, which have counts but no individual requests.

Save the sample shown under "The file" as `samples.jsonl` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: samples.jsonl
    dataFormat: locust-workers
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=request`. The sample gives 3 requests with 0 failed. The replay runs no load tool and sends no traffic.

## The file

The [`locust` executor](ref-executor-locust.html) with `master` mode writes `samples.jsonl`: `miniperf -n locust-master.yaml`. One JSON object per worker report, with `kind: "worker"`, `worker`, `users`, `stats` and `errors`. Each report adds new counts.

```json
{"kind":"worker","worker":"east","users":1,"stats":[{"name":"Checkout","method":"GET","num_requests":2,"num_none_requests":0,"num_failures":0,"num_reqs_per_sec":{"1710000000":2},"num_fail_per_sec":{},"total_content_length":200,"total_response_time":80}],"errors":{}}
{"kind":"worker","worker":"west","users":1,"stats":[{"name":"Checkout","method":"GET","num_requests":1,"num_none_requests":0,"num_failures":0,"num_reqs_per_sec":{"1710000000":1},"num_fail_per_sec":{},"total_content_length":100,"total_response_time":70}],"errors":{}}
```

## What you get

- The counts become aggregated request rows per label and second. Late updates are added to their second.
- Failures and their messages become error rows.
- There are no individual durations or histogram, so percentiles are unavailable. Gate on counts and averages.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `locust-workers`, required | The file name does not select a reader. |
| `dataFilePattern` | glob; unset | Use instead of `dataFile`. Each match, up to 64, is a separate worker, in name order. |
| `dataFormatVersion` | 1; unset | Reject a reader revision you did not expect. |

## Limits and errors

A file can be up to 64 MiB with lines up to 8 MiB. The results can have up to 100,000 rows and 64 MiB. A line that is repeated in the file is counted twice. One bad line rejects the whole file.

## Related

[`locust` executor](ref-executor-locust.html) · [Replay Locust master reports](../../../guides/merge-results.md#replay-locust-master-reports) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
