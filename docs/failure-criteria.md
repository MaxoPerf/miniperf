# Failure criteria

A failure criterion says when a run fails. It is the only pass or fail language in MiniPerf. Write each rule as one line of text:

```yaml
version: 1
baseURL: http://127.0.0.1:41417
headers:
  X-Reader: guest
scenarios:
  browse:
    steps:
      - request: /api/books
        label: Books
reporting:
  - module: passfail
    criteria:
      - p95 of Books > 500ms
      - fail > 1%
      - hits of Books < 1
```

A rule says what is wrong. `p95 of Books > 500ms` fails the run when the 95th percentile of `Books` is above 500 ms.

## Text form

```text
SUBJECT [of LABEL] OP LIMIT
```

- `OP` is one of `>`, `>=`, `<`, `<=`, `=`, `==` and `!=`. Spaces around it are optional.
- A time limit takes `ms`, `s`, `m`, `h` or `d`, for example `500ms`, `1.5s` or `1m30s`. A number without a unit is in seconds.
- `fail`, `succ` and `rc` rules take a count (`fail > 5`) or a share of samples (`fail > 1%`).
- Put a label with `:` or `,` in quotes: `p95 of 'GET /books: list' > 1s`.
- Text before a `:` is your own message for the rule: `Checkout is slow: p95 of Checkout > 2s`.

## Subjects

| Subject | Meaning |
| --- | --- |
| `p0` to `p100`, such as `p95` or `p99.9` | Response time percentile. |
| `avg-rt` | Average response time. |
| `avg-lt` | Average latency, the time to the first byte. A request step measures it; a transaction does not. A request that got no answer has none, and the average is over the others. When a passed request has no latency, the average is unavailable. |
| `avg-ct` | Average time to open the connection. |
| `stdev-rt` | Standard deviation of the response time. |
| `bytes` | Bytes received, with a unit such as `1kb` or `2mb`. |
| `hits` | Number of samples. |
| `succ` | Passed samples. |
| `fail` | Failed samples. |
| `rc404`, `rc5??`, `rc*` | Requests with a matching status code. A request without an answer counts in the total and matches no code. |

## Labels

Without `of`, a rule reads all samples. With a label it reads one of these:

1. A `transaction` name.
2. A scenario name, when a step stands outside the transactions.
3. The `label` of a `request` step. Write `label` beside `request`, not inside it.

`rc` rules read requests only. A label that matches nothing is reported before any traffic.

## Error budget

Without a `fail` rule, a failed step ends that user and the run exits 1.

With a `fail` rule, MiniPerf counts the failed iteration and the user starts the next one. The rule then decides the result. `fail > 1%` lets one in a hundred fail.

Only a `fail` rule does this, and only for the samples it counts. A `p95`, `hits` or `rc` rule never hides a failed step.

## When rules are checked

A rule without a time window is checked at the end of the run. A rule with a time window, such as `avg-rt > 250ms for 30s`, is checked every second while the run goes on, and so is a rule with `stop`.

The action after the comma says what happens when the rule is met. `stop as failed` ends the run about a second after the window is full: users finish the step they are in, within the grace time, and the run exits 3. `stop as non-failed` ends it the same way with exit 0. `continue` and `continue as non-failed` let the run go on; the second one never fails it. A rule without an action never stops the run in a steps file. See [passfail rules](https://miniperf.io/library/ref-results.html#passfail-rules).

## Exit codes

| Code | Meaning |
| --- | --- |
| 0 | The run passed. |
| 1 | A step or a check failed, or the test could not start, for example because a secret is missing. |
| 2 | Usage error, such as an unknown option. |
| 3 | A failure criterion failed. |
| 4 | Only `miniperf ci --frozen`: a lock is stale or missing. |

## No goals

MiniPerf has no `thresholds`, `expect` or other goal keyword. It reports such a key as unknown and points here. Write the opposite of your goal: for "95 percent under 500 ms", write `p95 > 500ms`.
