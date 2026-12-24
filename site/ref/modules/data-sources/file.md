# file data source: dataset rows from a CSV file

Reads dataset rows from a CSV file in the project. Use it for test accounts or inputs that you keep outside the journey.

Save these three lines as `users.csv`:

```text
name,book
Ada,17
Sam,42
```

```yaml
version: 1
datasets:
  users:
    file: users.csv
execution:
  - scenario: read
    concurrency: 2
    iterations: 2
scenarios:
  read:
    steps:
      - assert: '${data.users.name} != "" && ${data.users.book} != ""'
```

Save it as `file.yaml` next to the CSV and run `miniperf run file.yaml`. It completes 4 iterations. Each of the two users keeps one row.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `file` | path, required | A CSV file, relative to the project directory. |
| `allocation` | `unique-per-user` (default) or `unique-per-iteration` | One row for each user, or a new row for each iteration. |
| `exhaustion` | `error` (default) or `reuse` | Stop when rows run out, or start over. Reuse can give the same row to several users at once. |

## Limits and errors

- The first line holds the column names. Names must be unique, and every row needs the same number of cells.
- The delimiter is a comma. Quote a value with `"` to keep commas or line breaks in it. Blank lines and a byte order mark are ignored.
- All values are strings.
- The path, after links are resolved, must be a regular file inside the project, or the run fails with `Dataset outside project`.
- With a schedule of fixed iterations, too few rows fail before the run with `Dataset exhausted`.

## Related

- [`rows` data source](ref-data-source-rows.html)
- [Datasets and allocation](../../journey.md#datasets-and-allocation) and [pass data between API requests](../../../guides/api-data.md)
- [cities.yaml example](../../../../examples/api/journey/cities.yaml)
