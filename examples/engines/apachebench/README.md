# ApacheBench exchange-v1
<!-- navigation {"testType":"Load","executor":"ab","difficulty":"Advanced","requires":["Node.js","Linux","C compiler"],"location":"Local","format":"C"} -->

From the repository root, build this local binary only from the verified release. Running the sample workload sends HTTP requests and can save response bodies. Use a disposable service with synthetic data.

A hash mismatch stops the build. Keep only the reviewed binary and discard the temporary build folder.

[Watch the ApacheBench executor run](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/executor-ab.gif) · [Full-size still](https://raw.githubusercontent.com/MaxoPerf/miniperf/main/site/assets/tours/executor-ab.png)

The clip runs:

<!-- file: ab.yaml -->
```yaml
execution:
  - executor: ab
    scenario: sample
    concurrency: 1
    iterations: 2  # Two GETs
scenarios:
  sample:
    requests:
      - url: http://127.0.0.1:8787/?item=atlas  # Local Books server
```

```sh
miniperf ab.yaml
```

ApacheBench's GNUplot file sorts durations and has no request ID or HTTP status. For per-request results on mixed traffic, build the adapter’s optional producer from Apache HTTP Server 2.4.66 release sources on Linux. It uses ApacheBench's existing socket, request buffer, response parser and completion clock. Recording adds work in the benchmark process. The output pipe can slow that process when the runner is busy.

With a C compiler, patch, Apache development headers, APR, APR-util and OpenSSL development packages installed, run the following command. The script verifies the exact SHA-256 of the separately obtained Apache-licensed source before applying the bundled patch. The release archive preserves the expanded revision string in the file.

```sh
sh examples/engines/apachebench/build.sh /path/to/httpd-2.4.66/support/ab.c /absolute/path/to/ab-exchange
```

```yaml
modules:
  ab:
    path: /absolute/path/to/ab-exchange
    result-format: exchange-v1
settings:
  captureErrorBodies: true
execution:
  - executor: ab
    scenario: mixed
    concurrency: 3
    iterations: 3
scenarios:
  mixed:
    keepalive: true
    requests:
      - url: http://localhost:8080/work
        label: work
```

The runner probes the executable before starting the workload. This mode supports fixed-count plaintext HTTP GET with concurrency 1–64. Both fresh connections and native keep-alive reuse are supported. HTTP 2xx passes, 3xx–5xx fail, and a missing final status leaves the outcome unavailable. A native length or I/O error on a 2xx completion records a known failure with unavailable subclass. ApacheBench can retry certain connection failures before recording a timing. Its aggregate error counters can therefore describe additional attempts.

With capture enabled, an actual 3xx–5xx response can contribute request and response headers and up to 65,536 body bytes to the existing redacted evidence store. The response byte count describes the observed entity. Transfer encoding, non-identity content encoding and a conflicting Content-Length leave the entity unavailable. Malformed or folded headers prevent exchange capture. Each connection retains at most one body prefix. Capture off sends only numeric measurements. The original TSV remains independently replayable for timing alone. Omitting `result-format` selects ordinary ApacheBench reporting.

## Producer protocol

`--miniperf-exchange-version` prints `miniperf-ab-exchange-v1`. The runner creates a private fd 3 for the benchmark and sets `MINIPERF_AB_EXCHANGE_FD3` to `timing` or `capture`. At each native stats insertion the producer writes one newline-terminated, tab-separated ASCII record, beginning with `MPAB1`. Its eight unsigned decimal fields are the 1-based completion sequence, native start epoch milliseconds, rounded elapsed milliseconds, rounded connect milliseconds, rounded wait milliseconds, HTTP status (0 for unavailable), native error flag (0 or 1), and observed body byte count. The rounding is identical to GNUplot output. Captured HTTP failures add exactly three base64 fields for the request header block, response header block and observed body prefix. Headers use ApacheBench's 8192-byte bound. The runner validates frame bounds, sequence and final population before successful completion. The native producer SHA-256 is checked at build time. Other binaries claiming this capability must be explicitly trusted by the operator.

The patch applies to Apache HTTP Server’s Apache-2.0 licensed `support/ab.c`. [Apache HTTP Server release archives](https://archive.apache.org/dist/httpd/)

[All examples](../../README.md)
