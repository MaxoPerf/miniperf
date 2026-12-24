# Aggregators that combine samples

An aggregator decides how a run's samples become totals, labels and percentiles, or whether it counts functional test cases.

## Select an aggregator

Name one aggregator in `settings.aggregator`. Its settings go under `modules.NAME`. The default is `consolidator`.

```yaml
# part of a file
settings:
  aggregator: consolidator
modules:
  consolidator:
    percentiles: [50, 95, 99]
```

The `-func` option selects `functional-consolidator` and turns off the live console. It needs the default configuration, so it does not work with `-n`.

`miniperf plugin list --built-in` shows each aggregator as `miniperf:NAME`. YAML accepts `NAME` or `miniperf:NAME`. A plugin's aggregator is written `plugin:NAME`, needs its package in `settings.plugins` and receives samples next to MiniPerf's own totals. To write one, see [connect a reader, aggregator, listener and reporter](../../guides/read-your-format.md).
