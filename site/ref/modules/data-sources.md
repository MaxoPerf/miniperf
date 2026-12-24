# Data sources for datasets

A data source supplies the rows of a journey dataset. Steps read the current row as `${data.NAME.field}`.

The key you write under `datasets.NAME` selects the source. `rows` selects the inline source and `file` the CSV source:

```yaml
# part of a file
datasets:
  users:
    file: users.csv
```

Write exactly one of `rows`, `file`, `generate` or `plugin` in a dataset. `generate` builds rows from a template and is not a separate part. No source is the default.

`miniperf plugin list --built-in` prints `miniperf:rows` and `miniperf:file`, but you cannot write them as `plugin:`. Use the short keys. A plugin source is written `plugin: "id:name"` with optional `with`. See [engine plugins](../../guides/engine-plugins.md) to write one.

`allocation` and `exhaustion` work the same for every source. See [datasets and allocation](../journey.md#datasets-and-allocation). Scenarios of external engines have their own [`dataSources` key](ref-workload.html).
