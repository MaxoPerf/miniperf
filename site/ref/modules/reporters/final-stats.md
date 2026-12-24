# final-stats reporter: summary table and CSV or XML export

Prints totals, percentiles and a row per label when the run ends, and can export them. It is on by default, and `final_stats` is another spelling of the same reporter.

<!-- file: final-stats.yaml -->
```yaml
~reporting:
  - module: final-stats
    summaryLabels: true
    failedLabels: true
    dumpCsv: stats.csv
    dumpXml: stats.xml
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf final-stats.yaml
```

The log shows the sample count, percentiles and a `Request label stats` table, and writes `stats.csv` and `stats.xml` next to the file. `~reporting` replaces the default list, so the summary appears once.

## Settings

Set these on the `reporting` entry.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `summary` | boolean, `true` | Sample count and failure rate. |
| `percentiles` | boolean, `true` | Average and percentiles, at the levels of the `consolidator`. |
| `summaryLabels` | boolean, `true` | Table with status, success, mean time and errors per label. |
| `failedLabels` | boolean, `false` | Failure count per failed label. |
| `testDuration` | boolean, `true` | Elapsed time of the run. |
| `dumpCsv`, `dumpXml` | path, unset | Export, relative to the project. |
| `report-tests` | string, `failed` | Functional runs: `failed` prints failed and broken cases. Another value, such as `all`, prints every case. |
| `print-stacktrace` | boolean, `true` | Functional runs with all cases: `false` hides stack traces. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |

The summary uses transactions, else requests, else steps, and names the tier when it is not transactions.

## Limits and errors

- Functional runs write no CSV or XML.
- A cloud run prints the totals of the MaxoPerf run, with percentiles 90 and 95 per label and 50 and 99 for the whole run.
- An interrupted run that was forced to terminate prints nothing.

## Related

- [Reporters](ref-modules.html#reporters)
- [Aggregation and units](ref-results.html#aggregation-and-units)
