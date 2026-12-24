# passfail service: fail a run on criteria

Evaluates failure criteria against the same samples the reports use, and exits 3 when a rule fails. Use it to give a CI job a clear verdict.

The example replays a small results file, so it sends no traffic.

<!-- file: passfail.yaml -->
```yaml
services:
  - module: passfail
    criteria:
      - fail of lookup > 1%
      - p95 > 500ms, continue as failed
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,900,lookup,500,Error,false\n' > sample.jtl
miniperf passfail.yaml
```

A table lists both rules as `FAILED` with the measured values, and the exit code is 3. A rule states what is wrong, not the goal.

## Settings

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `criteria` | list of strings or mappings, empty | The rules. No rules exist by default. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |

`passfail` may also be listed under `reporting`. Both places feed one evaluator, services first, so declare each rule once. A `criteria` list on an execution or a scenario limits its rules to that scenario. `modules.passfail` has no settings.

A string is `[message: ]subject[ of label] operator limit[ for|within|over duration][, stop|continue[ as failed|non-failed]]`. A mapping uses these keys:

| Key | Type and default | Meaning |
| --- | --- | --- |
| `subject` | required | `avg-rt`, `avg-lt`, `avg-ct`, `stdev-rt`, `p0` to `p100`, `concurrency`, `hits`, `bytes`, `succ`, `fail` or a code pattern such as `rc503` or `rc5??`. |
| `condition` | required | `=`, `==`, `!=`, `<`, `<=`, `>` or `>=`. |
| `threshold` | required | Number or string. Times take `ms`, `s`, `m`, `h`, `d`. Bytes take `b`, `k`, `m`. `%` works with `succ`, `fail` and `rc`. |
| `tier` | `transaction` | `transaction`, `step` or `request`. |
| `label` | all labels | Exact label. |
| `logic`, `timeframe` | `for`, 0 | `for`, `within` or `over`, and a window of whole seconds. |
| `stop`, `fail` | `true`, `true` | Whether to stop early, and whether the run fails. |
| `message` | unset | Your own text for the rule. |
| `optional` | `false` | Skips the rule when its label never appeared. |

## Limits and errors

- Without `timeframe`, a rule is checked once at the end, so `stop` cannot end the run early.
- A rule whose label never appeared fails a local run with exit 3. A rule with `fail: false`, a run that another rule stopped early and a managed worker only warn.
- A triggered rule stays triggered.
- Locust measures requests only, so a transaction rule judges each request as a transaction.
- Custom criterion classes are not supported.
- Replayed functional cases are not samples, so rules do not read them.

## Related

- [Failure criteria](../../../../docs/failure-criteria.md): the text form and exit codes.
- [Pass/fail rules](ref-results.html#passfail-rules) and [evaluation windows](ref-results.html#evaluation-windows-and-missing-data).
