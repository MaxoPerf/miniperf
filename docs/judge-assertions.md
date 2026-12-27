# Check answers with an AI judge

A `judge` block scores an API response against a rubric you write in plain language. It runs only after every deterministic key on the same step passed, so a status, `assert` or schema failure is always reported as such and never reaches a model. Use it for checks a fixed rule cannot make, such as "the summary names the order and a delivery date".

The block works on `request`, `websocket` and `grpc` steps in schema 1.26.0, with the status, headers and body of the response as evidence. Browser steps and native load drivers do not accept `judge:` yet: a `judge` there fails loudly. The scoring pipeline already accepts browser and load evidence shapes, but nothing feeds them at run time.

Configure the judge with `--judge-provider`, `--judge-model`, `--judge-endpoint` and `--judge-api-key-env` on `miniperf run`, or the matching `MINIPERF_JUDGE_PROVIDER`, `_MODEL`, `_ENDPOINT` and `_API_KEY_ENV` variables, which also apply to the assistant and SDK run paths. The key is read from the named environment variable. A step with no provider fails as `judge_unavailable`. `--judge-model` also completes a `judges` entry that names no model, unless `--judge-provider` names another provider. Every provider except the `codex`, `claude`, `cursor` and `agy` agents needs a model. `check` refuses a judge provider that cannot run, including `maxoperf`.

[`examples/api/journey/judge.yaml`](../examples/api/journey/judge.yaml) is a worked project. Replace the example origin and pass the model with `--judge-model`. The file holds no credential. Name a provider with `judges` or set a default as above, and give its credential through the environment, never in the project.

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

## Calibrate a judge with `miniperf judge`

`miniperf judge calibrate CORPUS.json [--provider NAME] [--model NAME] [--endpoint URL] [--api-key-env NAME]` scores a saved corpus of labelled responses and reports how the judge agrees with the labels. Set a default judge for every run with `--judge-provider`, `--judge-model`, `--judge-endpoint` and `--judge-api-key-env`, or `MINIPERF_JUDGE_PROVIDER`, `MINIPERF_JUDGE_MODEL`, `MINIPERF_JUDGE_ENDPOINT` and `MINIPERF_JUDGE_API_KEY_ENV`.

## Outcomes

A judge step passes or fails on its score. Every other result is a stable code listed in [judge outcomes](errors.md#judge-outcomes): `judge_unavailable`, `judge_uncertain`, `judge_refused`, `budget_exhausted` and `score_regression`. None is retried automatically.

<a id="deterministic_precheck_failed"></a>A failed deterministic key no longer has its own judge outcome. It fails as an ordinary HTTP assertion and no judge is called.

`budget.max_cost_usd` fails closed: if a call's cost cannot be priced (a `byo`, `openai` or `anthropic` model missing from the price table, or a reply without token usage such as a streamed one), the judge stops with `budget_exhausted` and the reason `cost unknown, cannot enforce budget`. The `local` provider costs nothing and is always allowed. Without `max_cost_usd`, nothing changes.

## Receipt

Each result records the provider and model, the SHA-256 of the rubric, the sample and judge counts, the score, the time spent in the model and the cost. An unknown cost is left out, never recorded as zero.

## What this does not do

It does not replace deterministic checks, grant access to a page, or redact evidence. The caller redacts evidence before it reaches a judge. A baseline compares scores only. It never reads a stored response. For model decisions made during a run, see [runtime assertions](api-runtime.md#assert-over-a-private-socket).
