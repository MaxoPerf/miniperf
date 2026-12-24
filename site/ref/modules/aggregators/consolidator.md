# consolidator aggregator: totals, labels and percentiles

Groups load samples by time, scenario, label, tier and outcome, and sets which percentiles the reports show. It is the default for load tests.

<!-- file: consolidator.yaml -->
```yaml
settings:
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 95, 99]
    ignoreLabels: [ignore]
    generalizeLabels: 500
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,37,lookup,200,OK,true\n' > sample.jtl
miniperf consolidator.yaml
```

The final summary shows percentiles 50, 95 and 99.

## Settings

Set these under `modules.consolidator`.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `percentiles` | list of numbers 0 to 100, `[0, 50, 90, 95, 99, 99.9, 100]` | Levels in reports. Sorted, duplicates removed. |
| `ignoreLabels` | list of strings, `[ignore]` | Drops transactions whose label starts with a prefix. Case matters. `[]` keeps all. |
| `generalizeLabels` | number, `500` | Limit of distinct transaction labels per reader before similar ones are grouped. `0` keeps all names. |
| `min-buffer-len` | duration, `2s` | Least delay before a replayed JTL second is closed. |
| `max-buffer-len` | duration, unlimited | Greatest delay. |
| `buffer-multiplier` | number 0 or more, `2` | Delay as a multiple of a response time percentile. |
| `buffer-scale-choice` | number, `0.5` | Which percentile: its position in the sorted list, from 0 to 1. |

`settings.rampUpExclude: true` leaves the longest configured ramp-up out of cumulative transaction summaries and rules without a time window.

The buffer settings apply to JTL replay with `tail` or with label ordering. Use a list for `ignoreLabels`: a plain string is read as one prefix per character.

## Limits and errors

- Label settings act on transactions only. Steps and requests keep their names.
- A value in `percentiles` outside 0 to 100 fails the run.

## Related

- [Local consolidator labels and ramp-up](ref-results.html#local-consolidator-labels-and-ramp-up)
- [Aggregation and units](ref-results.html#aggregation-and-units)
