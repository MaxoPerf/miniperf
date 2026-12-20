# Judge assertions

A `judge` block scores a response, a browser observation or a sampled load response against a rubric you write in plain language. It runs only after every deterministic key on the same step passed, so a status, `assert` or schema failure is always reported as such and never reaches a model. Use it for checks a fixed rule cannot make, such as "the summary names the order and a delivery date".

The block works on `request`, `websocket` and `grpc` steps in schema 1.25.0. The same pipeline handles three kinds of evidence, with no per-surface setting in the YAML:

| Evidence | Source |
| --- | --- |
| API | the status, headers and body of a response |
| Browser | a redacted observation with its screenshot |
| Load | one sampled response from a load run |

[`examples/journey/judge.yaml`](../examples/journey/judge.yaml) is a worked project. Replace the example origin. The file holds no credential. Name a provider with `judges`, and give its credential through the provider settings, never in the project.

```yaml
judge:
  rubric: The summary names the order, its total and a delivery date in plain language.
  threshold: 0.8        # default 0.7
  samples: 3            # 1 to 5, scores are averaged
  vote: majority        # majority, unanimous or any, across judges
  judges: [{provider: local}]
  baseline: {run: latest, max_score_drop: 0.05}
  budget: {max_cost_usd: 0.05, timeout_ms: 20000}
```

## Outcomes

A judge step passes or fails on its score. Every other result is a stable code listed in [judge outcomes](errors.md#judge-outcomes): `deterministic_precheck_failed`, `judge_unavailable`, `judge_uncertain`, `judge_refused`, `budget_exhausted` and `score_regression`. None is retried automatically.

## Receipt

Each result records the provider and model, the SHA-256 of the rubric, the sample and judge counts, the score, the time spent in the model and the cost. An unknown cost is left out, never recorded as zero.

## What this does not do

It does not replace deterministic checks, grant access to a page, or redact evidence. The caller redacts evidence before it reaches a judge. A baseline compares scores only. It never reads a stored response. For model decisions made during a run, see [runtime assertions](runtime-assertion.md).
