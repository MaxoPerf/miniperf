# junit-xml reporter: write results as JUnit XML

Writes a JUnit XML file from transaction labels, failure criteria or functional test cases. Use it to show results in a CI system.

<!-- file: junit-xml.yaml -->
```yaml
execution:
  - executor: external-results-loader
    dataFile: sample.jtl
reporting:
  - module: passfail
    criteria:
      - fail > 1%
  - module: junit-xml
    dataSource: pass-fail
    filename: checks.xml
```

```sh
printf 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,900,lookup,500,Error,false\n' > sample.jtl
miniperf junit-xml.yaml
```

The run exits 3 and `checks.xml` has one test case with an error for the rule.

## Settings

Set these on the `reporting` entry.

| Setting | Type and default | Meaning |
| --- | --- | --- |
| `dataSource` | `sample-labels` or `pass-fail`, `sample-labels` | One case per transaction label, or one per criterion. |
| `filename` | path, `xunit.xml` in artifacts | Relative to the project. An existing file is overwritten. The default name gets a number suffix instead. |
| `runAt` | provisioning name, unset | Keeps the entry only for that provisioning. |

With `sample-labels`, functional cases are used when the run has them. `pass-fail` always writes criteria.

## Limits and errors

- For load tests, an assertion failure becomes `failure`, other failures become `error`, and a label with only unknown verdicts is `skipped`.
- A criterion without data is an `error`. A skipped optional rule is `skipped`.
- A functional case without a duration has no `time`.
- No label report is written when there are no samples.

## Related

- [Reporters](ref-modules.html#reporters)
- [Evidence and exported reports](ref-results.html#evidence-and-exported-reports)
