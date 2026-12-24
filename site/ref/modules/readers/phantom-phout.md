# phantom-phout reader: Phantom phout results

Reads a completed Linux Phantom `phout` file (`logger_brief_t` with Unix time). Use it to report a Phantom run in MiniPerf.

Save the sample shown under "The file" as `phout` next to this YAML.

```yaml
execution:
  - executor: external-results-loader
    dataFile: phout
    dataFormat: phantom-phout
```

Save it as `replay.yaml` and run `miniperf -n -o settings.artifactsDir=replayed replay.yaml`, then `miniperf inspect replayed --tier=transaction`. The sample gives 2 transactions with 1 failed. The replay runs no load tool and sends no traffic.

## The file

Phantom writes it through `io_benchmark` with a brief logger in Unix time. The repository has a [loopback configuration](../../../../examples/engines/phantom/loopback.conf). Twelve tab-separated columns: time (seconds with three decimals), tag, elapsed, connect, send, latency, receive, event loop time (microseconds), bytes sent, bytes received, network errno and HTTP status.

```text
1700000000.100	browse	41000	1000	200	39000	800	40000	120	512	0	200
1700000000.400	pay	55000	1000	200	53000	800	54000	130	300	0	503
```

## What you get

- Each line is one transaction named by the tag, with elapsed, connect and latency times and received bytes.
- A final status of 2xx or 3xx passes. 4xx and 5xx fail by status. A nonzero errno fails as `ERRNO_<n>`.
- The file has no assertion results.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataFile` | path, required | One finished file, relative to the project directory. |
| `dataFormat` | `phantom-phout`, required | The file name does not select a reader. |
| `settings.captureErrorBodies` | boolean, default on | Keep request and response evidence of failures. |
| `phantomFullLog` | path; unset | A `logger_default_t` log. Failed samples then keep their request and response as evidence, while `captureErrorBodies` is on. |

## Limits and errors

Each file can be up to 16 MiB and 100,000 samples. With `phantomFullLog`, every failed sample needs exactly one matching exchange or the import fails. The native test uses Phantom 0.14.0~pre65load5nmu.

## Related

[Replay a Phantom result file](../../../../docs/phantom-phout.md) · [Phantom example](../../../../examples/engines/phantom) · [Import results from another tool](../../../guides/import-results.md) · [`external-results-loader` executor](ref-executor-external-results-loader.html) · [Import formats](../../../../docs/import-formats.md)
