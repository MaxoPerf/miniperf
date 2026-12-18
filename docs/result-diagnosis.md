# Diagnose a result: filtered percentiles, replayed LDJSON and failed exchanges

This guide connects three result features that are described in detail in [Reading a local run](results.md). Each section ends with a command whose outcome you can check. None of the replay commands contact the original application.

## Read a filtered percentile

A percentile comes from a histogram of response times. MiniPerf stores transaction timings in a three-significant-digit histogram. Each key is the upper equivalent of its bucket in milliseconds. Reports and criteria pick the first bucket whose cumulative count reaches the requested percentage and show its lower equivalent in seconds. A 2048 ms transaction therefore shows 2.048 s at p100, while its saved key is 2049 ms.

Filtering selects a population before the percentile is read. Merge frequencies, never percentiles: averaging two workers' p95 values is wrong.

```sh
node examples/extensions/result-aggregator/result-aggregator.mjs
miniperf inspect DIR --plain --filter=passed
miniperf inspect DIR --plain --filter=failed_error_code
```

Expect 19 passed transactions with a p99 of 10 ms and, unfiltered, one slow 503 that sets p99. An assertion-only selection with no samples reports its percentiles as unavailable, not zero. Choose levels with `modules.consolidator.percentiles`.

## Replay functional LDJSON

Select `dataFormat: functional-ldjson` on an `external-results-loader` execution. Each UTF-8 line is one case with `test_suite`, `test_case`, `status`, epoch `start_time` and `duration` in seconds. Keep those names exactly. Omit `errorsFile`, because each case carries its own error.

```sh
cd examples/performance/functional-replay
miniperf -n replay.yml
```

The [saved cases](../examples/performance/functional-replay/cases.ldjson) are the input. Open `checkout.xml`: it holds four cases, including a skipped case, a failed assertion and a broken test. A successful import can contain failed tests, so read the report before treating the run as passing.

## Find out why a request failed

Supported local adapters capture and redact failed HTTP exchanges by default. Counts always include failures. A retained exchange is a representative sample, so 100 errors do not imply 100 bodies. A missing body means the format never recorded it, capture was disabled, or the payload was not text.

```sh
miniperf inspect DIR --tier=request --filter=failed_error_code --show-evidence
miniperf -o settings.capture-error-bodies=false -o settings.artifactsDir=results-private load.yaml
```

The first command prints retained exchanges. The second turns capture off for one run, so inspection shows `evidence_retained: false` and an empty evidence array while counts and failure criteria stay the same. Use a fresh directory for each run and omit `--show-evidence` when sharing output.
