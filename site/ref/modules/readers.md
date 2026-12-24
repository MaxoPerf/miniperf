# Readers for results files

A reader turns a results file from another tool into MiniPerf samples, so you can apply criteria and reports without sending traffic again.

Select a reader with `dataFormat` on an `external-results-loader` execution, or with `--format` on [`miniperf import`](../../guides/import-results.md):

```yaml
# part of a file
execution:
  - executor: external-results-loader
    dataFile: junit.xml
    dataFormat: junit-xml
```

Write a built-in name without a prefix. `miniperf plugin list --built-in` prints it as `miniperf:junit-xml`, but `dataFormat: miniperf:junit-xml` is not accepted. A plugin reader is written `plugin:reader`, for example `acme:csv`.

There is no default reader. MiniPerf detects `jmeter-csv`, `jmeter-xml`, `k6-json`, `k6-csv`, `ab-tsv`, `gatling-text` and `miniperf-ldjson` from the content. All other formats need `dataFormat`.

`dataFile` can also name a directory of up to 64 reports of one format. Each file counts as a worker, and repeated copies are skipped unless you set `duplicates: keep`.

To read a format that is not listed, [write a reader plugin](../../guides/read-your-format.md).
