# functional-consolidator aggregator: count functional test cases

Reports test cases as passed, failed, broken or skipped instead of treating them as load samples. Use it for functional suites, such as pytest or a saved functional results file.

The example replays one saved case.

<!-- file: functional-consolidator.yaml -->
```yaml
settings:
  aggregator: functional-consolidator
execution:
  - executor: external-results-loader
    dataFile: cases.ldjson
    dataFormat: functional-ldjson
reporting:
  - module: junit-xml
    filename: cases.xml
```

```sh
printf '%s\n' '{"test_case":"pay","test_suite":"Shop","status":"FAILED","start_time":1700000000,"duration":0.2,"error_msg":"declined","error_trace":null,"workerID":"A","path":[{"type":"method","value":"pay"}],"extras":{},"subsamples":[]}' > cases.ldjson
miniperf functional-consolidator.yaml
```

The summary shows `Total: 1 test` and the failed case, `cases.xml` records the failure, and the exit code is 0.

## Settings

This aggregator has no settings.

## Limits and errors

- A completed suite with failed cases can exit 0. Check the report or the runner's own result.
- Failure criteria read load samples, not replayed cases. A replay with a failed case and `fail>0` still exits 0.
- Only adapters that report cases use this mode. Load-only inputs gain no case report.
- `final-stats` controls the case output with `report-tests` and writes no CSV or XML.

## Related

- [Replay functional LDJSON](../../../../docs/native-reports.md#replay-functional-ldjson)
- [Example replay project](../../../../examples/functional-replay/replay.yml)
