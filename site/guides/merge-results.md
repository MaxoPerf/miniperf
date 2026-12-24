# Combine results from several files
<!-- navigation {"group":"results"} -->

Join reports from two workers, two engines or one split report into a single verdict. To import one file, follow [Import results from another tool](import-results.md).

## Replay two worker snapshots together

Use one manifest when multiple workers measured the same scenario. In this example the east clock was 200 ms slow. Create two finished Locust files and the manifest in a fresh directory.

```bash
mkdir results
cat > results/east.jsonl <<'DATA'
{"kind":"request","label":"Checkout","timestampMs":1710000000000,"elapsedMs":40,"outcome":"passed","code":"200","message":"","status":200}
DATA
cat > results/west.jsonl <<'DATA'
{"kind":"request","label":"Checkout","timestampMs":1710000000100,"elapsedMs":60,"outcome":"passed","code":"200","message":"","status":200}
DATA
cat > results/index.json <<'DATA'
{
  "version": 1,
  "format": "locust-requests",
  "shards": [
    {"worker":"east","file":"east.jsonl","offsetMs":200},
    {"worker":"west","file":"west.jsonl"}
  ]
}
DATA
```

Save this as `manifest.yaml` beside the `results` directory.

<!-- file: manifest.yaml -->
```yaml
settings:
  artifactsDir: merged-results  # Keep replay output separate from the inputs.
execution:
  - executor: external-results-loader
    dataFormat: manifest-v1
    dataFile: results/index.json  # Project-relative. Shard paths start beside index.json.
```

```bash
miniperf -n -q manifest.yaml &&
miniperf inspect merged-results --tier=request --plain
```

Expect two requests and zero failures. MiniPerf adds each clock offset before sorting events by timestamp. West comes first at `1710000000100`, then east at `1710000000200`. Durations stay unchanged. Both events share a scenario and carry their worker name in `event.workerId`.

- List 1–64 unique workers. Each shard needs a `format`, either its own or the top-level default. MiniPerf never guesses a shard’s format.
- Choose a snapshot format from the [finished report table](import-results.md#import-a-finished-native-report) or use `jmeter-csv`, `jmeter-xml`, `k6-json`, `k6-csv`, `ab-tsv`, `gatling-text` or `functional-ldjson`. Check `manifest.formats` in `miniperf inspect --formats --json` for the installed list.
- Add `phantom-phout` for completed Phantom transactions without HTTP evidence. Use `file` for remote case journals. Their required final reports count toward the segment and byte limits. Omit nested manifests, optional sidecars, `tail` and execution-level `dataFilePattern`.
- Use a separate manifest for `locust-workers` and timed `miniperf-ldjson`. Each worker needs KPI data. To include a matching nonempty error stream, use `{"worker":"east","format":"miniperf-ldjson","files":["east/maxoperf-kpis.ldjson","east/maxoperf-errors.ldjson"]}`. Keep the newline between files. Replay untimed markers separately with their sidecar.
- Keep each recorded runner in one worker and each measured population in one input. Aggregate clocks can move only by whole seconds, such as `offsetMs: 1000`. An offset of 500 would split a bucket whose individual request times are unknown, so MiniPerf rejects it.
- Set `offsetMs` or `offset-ms` to an integer from −86,400,000 to 86,400,000. Omit it for a synchronized clock.
- Use regular files that stay unchanged during replay. Keep the manifest inside the project and shards inside the manifest directory. Symlinks, path escapes, repeated paths and hard links to the same file are rejected. Distinct workers may submit identical bytes in separate files. See [skip retried reports](import-results.md#skip-retried-reports) if they are copies.
- Keep the manifest within 256 KiB. All workers together can have up to 256 file segments and 10,000,000 events. Aggregate reports, such as Locust master history, are limited to 100,000 events.

For large reports, check `manifest.streaming.formats` in `miniperf inspect --formats --json`. JMeter CSV and XML, k6 JSON and CSV, ApacheBench TSV, Gatling text and functional LDJSON share a 4 GiB input limit. Keep each non-XML record within 16 MiB including the line ending. All other formats in a manifest or result directory share a separate 16 MiB input limit.

MiniPerf reads large files in blocks. It retains the events to sort them across workers, so expect a delay before the first result. Events from streamed inputs may total up to 64 MiB as UTF-8 JSON. A report with many long labels or failure messages can reach this limit before the event count limit. A malformed final record fails the import before any event is published.

## Replay Locust master reports

MiniPerf’s Locust master writes a single `samples.jsonl` with batches of worker statistics. Wait for the run to finish. Each batch adds new counts, so copying a line twice counts the same work twice. Use `locust-workers` for this file and `locust-requests` for individual requests recorded by a local runner.

Try this synthetic example in a fresh directory. East reports two requests and west reports one in the same second.

```bash
cat > samples.jsonl <<'DATA'
{"kind":"worker","worker":"east","users":1,"stats":[{"name":"Checkout","method":"GET","num_requests":2,"num_none_requests":0,"num_failures":0,"num_reqs_per_sec":{"1710000000":2},"num_fail_per_sec":{},"total_content_length":200,"total_response_time":80}],"errors":{}}
{"kind":"worker","worker":"west","users":1,"stats":[{"name":"Checkout","method":"GET","num_requests":1,"num_none_requests":0,"num_failures":0,"num_reqs_per_sec":{"1710000000":1},"num_fail_per_sec":{},"total_content_length":100,"total_response_time":70}],"errors":{}}
DATA
cat > master.yaml <<'YAML'
execution:
  - executor: external-results-loader
    dataFormat: locust-workers
    dataFile: samples.jsonl  # One completed master file
YAML
miniperf -n -q -o settings.artifactsDir=master-results master.yaml &&
miniperf inspect master-results --tier=request
```

Check `summary.count` (3), `knownFailures` (0) and `avgRtSeconds` (0.05, or 50 ms). The reports contain no individual durations or histogram, so p95 and p99 remain unavailable.

MiniPerf adds each batch to the counts for its label and worker-reported epoch second, including late updates. It cannot correct clock skew between workers. For batches spanning multiple seconds, MiniPerf divides total response time and bytes across seconds in proportion to the request counts. If the batch includes requests without timing, affected seconds have no average. The user count reflects the reporting instant and may reach zero at shutdown.

Use one file up to 64 MiB with lines up to 8 MiB. After aggregation, the emitted KPI and error rows together must fit within 100,000 rows and 64 MiB. Omit `tail`, patterns and sidecars. For multiple masters, use an aggregate manifest within the [smaller shared limits](../../docs/native-reports.md#merge-completed-worker-reports).

## Replay a split report

Choose exactly one input per worker. Use `file` for one complete report, `files` for parts in the order you list them, or `pattern` when filenames determine the order. The paths start in the directory containing the JSON index.

Run this example in a fresh directory. East has one file. West splits a CSV row in the middle of the word `Checkout`. North stores its header and data in numbered files.

```bash
mkdir nested
header='timeStamp,elapsed,label,responseCode,success'
printf '%s\n' "$header" '1710000000000,40,Checkout,200,true' > east.csv
printf '%s\n%s' "$header" '1710000000100,50,Check' > west-start.csv
printf '%s\n' 'out,200,true' > west-end.csv
printf '%s\n' "$header" > nested/part-01.csv
printf '%s\n' '1710000000200,60,Checkout,200,true' > nested/part-02.csv

cat > split.json <<'DATA'
{"version":1,"format":"jmeter-csv","shards":[
  {"worker":"east","file":"east.csv"},
  {"worker":"west","files":["west-start.csv","west-end.csv"]},
  {"worker":"north","pattern":"nested/part-*.csv"}
]}
DATA
cat > split.yaml <<'YAML'
settings:
  artifactsDir: split-results
execution:
  - executor: external-results-loader
    dataFormat: manifest-v1
    dataFile: split.json  # Each worker contributes one report.
YAML
miniperf -n -q split.yaml &&
miniperf inspect split-results --tier=transaction --plain
```

Expect three transactions, zero failures and p95 of 60 ms. MiniPerf joins each worker’s raw bytes before parsing. It inserts no newlines, removes no repeated headers and counts duplicate samples. Include the CSV header only once per worker.

If you know which parts to expect, list them in `files`. MiniPerf stops if a listed part is missing. A pattern can match `part-01.csv` and `part-03.csv` without detecting that `part-02.csv` was already missing when the scan began.

Use `*` only in the filename. Patterns skip hidden names and must match at least one file. A matching name containing anything outside ASCII letters, digits, dots, underscores and hyphens stops the import. Matches sort in ASCII order, so pad numbers with zeros to keep `part-02.csv` before `part-10.csv`. Keep each scanned directory within 4,096 entries, including unrelated files.

## Combine JMeter CSV and k6 JSON

In a fresh directory, create two completed reports for the same checkout scenario. The first worker uses the manifest default. The second overrides it with `k6-json`.

```bash
# One JMeter transaction at 16:00 UTC, timed in milliseconds.
cat > checkout.jtl <<'DATA'
timeStamp,elapsed,label,responseCode,success
1710000000000,40,Checkout,200,true
DATA
# One independent k6 transaction in the same second.
cat > points.json <<'DATA'
{"metric":"http_req_duration","type":"Point","data":{"time":"2024-03-09T16:00:00.100Z","value":60,"tags":{"name":"Checkout","status":"200","expected_response":"true"}}}
DATA
cat > workers.json <<'DATA'
{"version":1,"format":"jmeter-csv","shards":[
  {"worker":"east","file":"checkout.jtl"},
  {"worker":"west","file":"points.json","format":"k6-json"}
]}
DATA
```

Save this as `mixed.yaml` alongside the three files.

<!-- file: mixed.yaml -->
```yaml
settings:
  artifactsDir: mixed-results  # Keep the original files untouched.
execution:
  - executor: external-results-loader
    dataFormat: manifest-v1
    dataFile: workers.json  # Both workers contribute to one scenario.
```

```bash
miniperf -n -q mixed.yaml &&
miniperf inspect mixed-results --tier=transaction --plain
```

Expect two transactions, zero failures and p95 of 60 ms. Both readers put these measurements on the transaction tier. If either worker file is malformed, fix the source before retrying. MiniPerf validates all workers before publishing any samples.
