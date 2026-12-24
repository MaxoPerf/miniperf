# rows data source: inline dataset rows

Supplies dataset rows that you write in the journey itself. Use it for a few fixed test users or values.

```yaml
version: 1
datasets:
  users:
    rows: [{name: Ada, book: 17}, {name: Sam, book: 42}]
execution:
  - scenario: read
    concurrency: 2
    iterations: 2
scenarios:
  read:
    steps:
      - assert: '${data.users.book} > 0'
```

Save it as `rows.yaml` and run `miniperf run rows.yaml`. It completes 4 iterations. Each of the two users keeps one row.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `rows` | list of mappings, required | One mapping per row. Values keep their YAML type, so numbers stay numbers. |
| `allocation` | `unique-per-user` (default) or `unique-per-iteration` | One row for each user, or a new row for each iteration. |
| `exhaustion` | `error` (default) or `reuse` | Stop when rows run out, or start over. Reuse can give the same row to several users at once. |

## Limits and errors

- With a schedule of fixed iterations, MiniPerf counts the needed rows before the run. Three users here give `Dataset exhausted: users needs 3 rows, found 2`.
- With timed schedules, rows are taken as users or iterations start. With several workers, each takes its own share, so one can run out before the others.
- Every row must be a mapping. A dataset takes only one of `rows`, `file`, `generate` and `plugin`.

## Related

- [`file` data source](ref-data-source-file.html)
- [Datasets and allocation](../../journey.md#datasets-and-allocation) and [pass data between API requests](../../../guides/api-data.md)
- [datasets.yaml example](../../../../examples/api/journey/datasets.yaml)
