# How results are measured

The artifact directory contains line-delimited JSON files for metrics and errors and a separate JSON file for captured exchanges. A completed line is one record. A metric line describes an observed population for one second, scenario, executor, label, sample kind and outcome. The scenario ID identifies the execution. The scenario reference links it to the project. Two executors can use the same request label.

This page explains how MiniPerf turns those records into percentiles and verdicts, and what a saved run keeps.

For managed load runs, [check the capture decision at launch](../site/guides/launch.md#check-a-launch-without-starting-work) before investigating a missing sample.

## When results appear

A streaming reader such as k6 publishes completed seconds while the run is active. It keeps two seconds of event time open for out-of-order results. After five seconds without new samples, it can publish its last observed second. If that reader later receives a sample for a second it already published, it counts the sample in the next open second.

A native suite such as Mocha reports after the suite completes. Its cases retain their original event seconds, even when k6 has already published rows for those seconds. Time-window criteria wait until the readers have finished reporting the seconds being evaluated. Consumers should group records by their timestamp and dimensions because parallel executors can append rows in a different order.

## Histogram precision

Transaction response times use a three-significant-digit histogram. Each histogram key is the upper equivalent value of its bucket, in milliseconds. Step and request sidecars instead round positive durations to the nearest integer millisecond, with ties rounded to even. The two tiers can therefore have different keys for the same measured duration.

For transaction durations of 10.5, 2048, and 4096 ms, the histogram is `{ "10": 1, "2049": 1, "4099": 1 }`. The raw sum is 6154.5 ms. The transaction wire record's squared sum is 21000302 ms², calculated from the histogram keys. Its average is 2.0515 seconds and its standard deviation is approximately 1.668921 seconds. The corresponding positive step durations use keys 10, 2048, and 4096. Raw local aggregate moments retain the measured durations.

Percentiles from the serialized histogram use the stored upper-equivalent keys. A native producer's own percentile display can use a lower-equivalent value for the same bucket. Historical records retain the histogram they supplied.

## Percentiles and verdicts

The local consolidator tracks 0, 50, 90, 95, 99, 99.9 and 100 percent by default. Set `modules.consolidator.percentiles` to a list to choose the levels, including fractional values such as 37.51. The running consolidator sorts the levels and removes duplicates. The local final-stats log, CSV and XML reports use this list for both the overall population and each request label.

For transaction reports and pass/fail criteria, each level selects the first HDR bucket whose cumulative count reaches that percentage. These surfaces report the bucket’s lower equivalent in seconds. A measured 2048 ms transaction therefore reports 2.048 s at p100, while its saved histogram key is 2049 ms. A failure criterion computes the percentile it names, also when that level is not in the list. An unavailable distribution leaves the criterion unavailable.


The run aggregator keeps counts, sums, squared sums, bounds and millisecond histogram counts. To combine several seconds, executors or runners, merge the frequencies for corresponding latency buckets. Select the first bucket whose cumulative count reaches the desired fraction of the population. Take [19 passed transactions at 10 ms from k6 and one HTTP 503 at 800 ms from JMeter](internals.md#from-native-records-to-the-wire). The merged frequencies are 19 at 10 ms and one at 800 ms. Rank 19 gives p95 of 10 ms. Rank 20 gives p99 of 800 ms. Averaging the two executors’ p95 values would give 405 ms.

Selecting **Passed** in the terminal gives 19 transactions and p99 of 10 ms. The unfiltered run still contains the HTTP 503. With the criterion `fail>0, continue as failed`, the runner completes the work and exits with code 3. A mixed historical result needs enough retained histogram data to establish which timing buckets contain successful samples.

## Saved run verdict

A local run saves its verdict beside the results, and `miniperf inspect` shows it again. Native journeys record `completed`, `criterion_failed` for a failed monitor criterion, `run_error` or `interrupted`.

## Run summary

Every local run that saves results writes `run-summary.json` (schema `run-summary` 1.0.0, mode 0600) into the results folder. `run --executor` writes none. It holds the project, target origin, users, start, duration and every criterion with its status (`ok`, `failed`, `notice`, `no data` or `not checked`) and value. For journeys on the built-in engine it also lists the failed steps: file, line, action, status, elapsed time, subject, expected value unless sensitive, and count. Actions and expected values are saved as written, with `${...}` not filled in. It never holds a value found in a response.

`miniperf inspect` reads it, `--compare` shows the change between two runs and `--html FILE` writes a page. See [why did my run fail](result-diagnosis.md#why-did-my-run-fail).

## Run the aggregation example

From a built checkout, run `node examples/extensions/result-aggregator/result-aggregator.mjs`. The example creates two independent workers' observations, merges their distributions with `ResultAggregator.merge`, requests four views with `snapshot`, and evaluates a failure criterion against the complete run. Its 19 fast passes and one slow 503 yield a 10 ms p95 and 1000 ms p99. The assertion-only selection is empty and its two percentiles are null. [Runnable example](../examples/extensions/result-aggregator/result-aggregator.mjs)
