# Replay a Phantom result file

Miniperf can read a completed Unix-time `logger_brief_t` report from Linux Phantom. Select the format explicitly in an `external-results-loader` scenario. A replay reads local files and sends no HTTP requests. Supplying `executor: pbench` still requires an executor registered under that name.

<!-- file: replay.yml -->
```yaml
execution:
  - executor: external-results-loader
    scenario: checkout
scenarios:
  checkout:
    data-format: phantom-phout
    data-file: phout
    phantom-full-log: full.log
settings:
  artifacts-dir: ./results
  captureErrorBodies: true
```

The example accepts the 12-column tab-separated HTTP report. The Unix timestamp is the measured sample start, to milliseconds. The label comes from the native tag. Elapsed time, connect time and latency come from native microseconds, and bytes count received data. The shared KPI rows retain elapsed moments and measured `avg_ct` and `avg_lt` in seconds, plus total `bytes`. `avg_ct` and `bytes` are omitted for a population with any missing measurement for that field. `avg_lt` is omitted when a passed sample has no latency; failed samples without one are left out of it. Send, receive and event-loop times remain available in the original phout. The report carries no assertion results. A final HTTP 2xx or 3xx passes, 4xx or 5xx fails by status, and a nonzero transport errno fails with its own code.

`phantom-full-log` accepts a matching native `logger_default_t` file. Capture verifies the request and response frame sizes, elapsed time, internal event time, transport errno and HTTP status against the entire phout before publishing. The full log omits the native tag and timestamp, so identical signatures, missing failed frames or mismatched files produce an explicit error. The stored URI is the request target exactly as recorded, subject to normal evidence redaction. Complete unencoded HTTP/1.x entity bodies support this capture. Encoded or partial entities carry an unavailable marker. Omitting the optional log retains metrics without bodies. With capture disabled the CLI only reads the phout.

```sh
miniperf -n replay.yml
miniperf inspect ./results --filter=passed
miniperf inspect ./results --filter=failed_error_code --show-evidence
```

Snapshot limits are 16 MiB per file and 100,000 samples. The native test uses the Linux amd64 Phantom package `0.14.0~pre65load5nmu`. Set `MINIPERF_TEST_PHANTOM_ROOT` to its extracted root to run the repository's [loopback HTTP workload](../examples/engines/phantom/loopback.conf).

On Linux amd64, CI verifies the native archive's SHA-256 digest and checks that every test ran. The `report-phantom` artifact contains the input provenance, candidate commit, and TAP with the measured native results. After a local build, run the same gate with `bash scripts/ci/qualify-phantom.sh /path/to/archive-cache /path/to/new-receipt`.
