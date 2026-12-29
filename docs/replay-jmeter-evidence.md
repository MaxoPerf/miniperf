# How JMeter files are replayed

Run `miniperf` with `external-results-loader` and select the JTL as `data-file`. A load test that saved a KPI CSV and a separate errors XML can use both files.

```yaml
execution:
  - executor: external-results-loader
    scenario: checkout
    data-file: kpi.jtl
    errors-file: errors.jtl
scenarios:
  checkout: {}
```

JMeter XML can contain the failed HTTP request and response. For example, a response can have HTTP status 200 and a failed content assertion. Replay records the original timestamp, elapsed time, assertion message, label, HTTP status, and the HTTP fields the listener retained. Each evidence item belongs to the replay execution's scenario, uses executor `external-results-loader`, and identifies its source as `jmeter-xml-jtl`. The requests do not run again.

A CSV or KPI summary provides no body bytes. A response-only HTTP sampler can provide its response even when it omitted the request method, headers or payload. An omitted method is empty and an omitted URL is null. A present, empty body is marked `known_empty`. Unreadable binary data and omitted payloads are marked `unavailable`. A transaction parent keeps its own fields. A nested request cannot supply its parent's body.

When both inputs are XML, pair listeners from the same recording. Replay matches occurrences within this execution by JMeter thread name, timestamp, elapsed time, label and response code. Repeated occurrences in one source survive. Replay chooses the record containing more observed body fields, then response data and additional HTTP metadata. An equally detailed errors-file record takes precedence. Conflicting observed URLs, methods or bodies fail the run without printing the conflicting values. Paired XML evidence is published at the final drain in timestamp order. Its reconciliation buffer is limited to 100,000 occurrences and 64 MiB. The main input supplies the KPI sample population. When KPI and error listeners both record an assertion, its named error frequency counts each observed occurrence once. Matching uses thread, millisecond timestamp, elapsed time, label, response code and assertion message. Additional occurrences in the errors file still contribute to the frequency.

The normal evidence writer masks sensitive headers, query parameters and recognized body fields and caps each exported body at 65,536 bytes. Set `settings.captureErrorBodies: false` to skip body capture while retaining replay results. Keep the original JTL private because it still contains the bytes JMeter recorded.

## CSV replay concurrency

For a JMeter CSV replay, the final CSV and XML reports and transaction concurrency criteria use the highest consolidated thread count observed. Within a second each input reader takes the maximum `allThreads` for the label, and separately for all labels. Independent readers contribute concurrently. When a reader has no samples in a later observed second, its previous point contributes to labels observed by the active readers. A new point replaces that reader’s previous set of labels. A point with a missing thread count makes the corresponding peak unavailable.

This report calculation follows the local CSV results loader even when the file contains `Hostname` or `grpThreads`. Saved KPI rows and SDK snapshots retain the highest measured reading of each second for each original host and reader. Those readings also support interval metrics sent to external reporters. A report population that mixes CSV replay with other observations has no comparable consolidated peak. The duration histogram always counts the actual samples.

## Concurrency from a replayed JMeter CSV

A JMeter CSV replay reads the measured `allThreads` value as an absolute concurrency gauge. Labels and thread groups in the same source share the highest reading in each second, as in the run that wrote the file. Distinct named hosts in a CSV and independently configured inputs contribute separate gauges. A missing reading, or an empty host in a CSV that explicitly declares `Hostname`, leaves the interval’s gauge unavailable. Result reports require known sample verdicts. A recorded failure contributes to failed counts even when the JTL does not identify its failure subclass.

## Late rows in a tailed JMeter CSV

For a single CSV input with `tail: true`, the SDK observation carries the original epoch milliseconds in `timestamp` and `timestampMs`. Its `consolidationSecond` gives the Unix second used by the aggregate report. The reader releases buffered seconds in event-time order after each poll. A row arriving after its original second has closed is counted once in the next open reporting second. Native elapsed time, HTTP outcome and the source timestamp keep their measured values. Closed KPI seconds become readable while the file is still open.

For example, after rows at offsets 0, 4 and 8 seconds, a newly appended row from offset 0 can report at offset 5. Rows present together at the first poll can still share offset 0. A shifted KPI row carries the aggregate concurrency. Its native gauge measurement occurred outside that reported second, so it has no in-second `concurrency_partitions` timestamp. On-time rows continue to carry their measured partition readings. Paired error files and saved LDJSON replay use their existing reconciliation paths.
