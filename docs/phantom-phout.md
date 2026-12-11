# Replay a native Phantom HTTP result

Miniperf can read a completed Unix-time `logger_brief_t` report from Linux Phantom. Select the format explicitly in an `external-results-loader` scenario. A replay reads local files and sends no HTTP requests. Supplying `executor: pbench` still requires an executor registered under that name.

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

The example accepts the 12-column tab-separated HTTP report. The Unix timestamp is the measured sample start, to milliseconds. The label comes from the native tag. Elapsed time, connect time and latency come from native microseconds, and bytes count received data. The shared KPI rows retain elapsed moments and measured `avg_ct` and `avg_lt` in seconds, plus total `bytes`. Each field is omitted for a population with any missing measurement for that field. Send, receive and event-loop times remain available in the original phout. The report carries no assertion results. A final HTTP 2xx or 3xx passes, 4xx or 5xx fails by status, and a nonzero transport errno fails with its own code.

`phantom-full-log` accepts a matching native `logger_default_t` file. Capture verifies the request and response frame sizes, elapsed time, internal event time, transport errno and HTTP status against the entire phout before publishing. The full log omits the native tag and timestamp, so identical signatures, missing failed frames or mismatched files produce an explicit error. The stored URI is the request target exactly as recorded, subject to normal evidence redaction. Complete unencoded HTTP/1.x entity bodies support this capture. Encoded or partial entities carry an unavailable marker. Omitting the optional log retains metrics without bodies. With capture disabled the CLI only reads the phout.

```sh
miniperf -n replay.yml
miniperf inspect ./results --filter=passed
miniperf inspect ./results --filter=failed_error_code --show-evidence
```

Snapshot limits are 16 MiB per file and 100,000 samples. The recorded native witness used Linux x86-64 Phantom `0.14.0~pre65load5nmu`, its matching shared modules and OpenSSL 1.1. The repository test runs this binary when `MINIPERF_TEST_PHANTOM_ROOT` and `MINIPERF_TEST_PHANTOM_TEMPLATE` point to the extracted packages and historic configuration template. The managed MaxoPerf smoke INI has a separate input contract. Neither pinned Taurus distribution dispatches that smoke or reads a raw phout.

The Linux amd64 `phantom-replay` CI job verifies the SHA-256 digests of the native archives and template, extracts them in a temporary directory, runs the loopback test and checks that every test ran. Its artifact contains the input provenance, candidate commit, and TAP with the measured native results. After a local build, run the same gate with `bash scripts/ci/qualify-phantom.sh /path/to/archive-cache /path/to/new-receipt`.
