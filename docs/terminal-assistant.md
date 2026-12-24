# Use the assistant in the terminal

Ask questions about a project or a result in your terminal. The assistant answers from local files. It sends data to a model only after you approve the request.

## Review a provider request

Select a provider with `--endpoint`, `--model` and `--prompt`. For `miniperf assistant`, `--provider` takes a provider kind, not an AI profile saved with `miniperf ai use`. Use a loopback endpoint for `--mode local` or HTTPS for `--mode byo`. For example, to review a request to your own endpoint, set `MODEL_URL` to its base URL including the API version and `MODEL_NAME` to a model it serves.

```bash
request=(assistant author --mode byo --endpoint "$MODEL_URL" --model "$MODEL_NAME"
  --prompt 'Suggest a three-iteration checkout test' --api-key-env MODEL_KEY)
miniperf "${request[@]}"
```

The preview shows the redacted request and its digest without sending it. Review the endpoint, model, prompt and any `--context` you added. Keep credentials and raw evidence out of context. Set `MODEL_KEY` through your environment and supply the reviewed digest to send the same request.

```bash
miniperf "${request[@]}" --send --approve-digest "$REVIEWED_DIGEST"
```

Changing the endpoint or payload requires a new digest. The client reads an OpenAI-compatible chat completion stream, stops at the first `[DONE]` marker and closes the connection. A stream that stalls or ends without that marker fails. Discard partial text after cancellation or failure. MiniPerf makes no automatic provider substitution.

You can preview the request above before setting `MODEL_KEY`. If you name a key with `--api-key-env`, set it before sending. [Inference plugins](inference-providers.md) and installed agents also require a named key to be set before previewing when you use that option.

Remove any surrounding whitespace and control characters from the key. MiniPerf checks for a configured key or the key inherited by an installed agent before printing previews, including file diffs. It checks streamed text across chunk boundaries, too. If the provider echoes the key, the request fails. Remove the credential from the prompt or context before starting a new preview.

## Draft a project from a description

`author --describe TEXT` sends your description with the MiniPerf project format, using the same preview, digest and `--send` approval. It takes the place of `--prompt`. Start a file, draft, then review the draft before you apply it.

```bash
miniperf init --type api --url "$TARGET_URL"
miniperf assistant author --provider claude --describe 'One user gets /health, then /orders'
miniperf assistant author --provider claude --describe 'One user gets /health, then /orders' --send --approve-digest "$REVIEWED_DIGEST"
```

Web addresses are redacted from provider requests, so the draft writes request URLs as `TARGET/path`. Replace `TARGET` with your address, then preview it with `--file miniperf.yaml --content "$(cat draft.yaml)"` and apply it with `--apply --confirm --base-digest`.

## Ask Claude or an installed agent

The assistant also accepts `--provider anthropic`, `codex`, `claude`, `agy` or `cursor`, through the same adapters as compilation and runtime evaluation. `author`, `diagnose` and `explain` use the same preview, digest and `--send` approval. The answer is printed once when it is complete.

`anthropic` sends one Messages request. It requires `--model` and, to send, `--api-key-env`. `--endpoint` defaults to `https://api.anthropic.com/v1/messages`.

```sh
miniperf assistant explain --provider codex --results artifacts/maxoperf-kpis.ldjson \
  --include-result-summary --prompt 'Which failure category was observed?'
```

An installed agent takes no `--endpoint` or `--mode`. `--model` is optional. It uses the CLI login, or the key named by `--api-key-env`. `agy` uses only its CLI login and refuses `--api-key-env`. MiniPerf starts it in an empty private directory with the [same restrictions as compilation](../site/guides/local-agents.md). The agent can forward the previewed text to its model provider.

To ask the model about a specific KPI artifact, combine `diagnose` or `explain` with `--results PATH --include-result-summary` and an explicit provider. The preview shows the exact outbound message. The summary contains the selected sample count, nonzero failure categories and counts, and p95/p99 in milliseconds. An unavailable count, breakdown or timing is `null`. The generated summary excludes paths, scenario names, sample labels, free-text errors and raw evidence. The preview also shows any context supplied with `--context`. With neither result-sharing flag, the client leaves KPI data out of the provider request.

```sh
miniperf assistant diagnose --results artifacts/maxoperf-kpis.ldjson --include-result-summary \
  --endpoint http://127.0.0.1:8080/v1 --model local \
  --prompt 'Which failure category was observed? Reply only with the category in the report.'
```

For a comparison, use `--include-result-comparison` instead of `--include-result-summary`. This previews only the `comparison` object as generated context. The same approval rules apply. Review the computed value in `results.comparison` before relying on a model's interpretation.

```sh
miniperf assistant explain --results artifacts/maxoperf-kpis.ldjson --filter passed \
  --include-result-comparison --endpoint http://127.0.0.1:8080/v1 --model local \
  --prompt 'What is the value of "p95DifferenceMs"? Reply with the exact key and value.'
```

## Explain a result window

Press `a` in the live or saved terminal to explain the current result scope. The terminal, `assistant explain --results` and the MCP `results_explain` tool share the deterministic comparison. The returned `explanation` includes the selected, all-sample and passed-only counts and histogram p95 values, the difference in milliseconds, and available failure counts. Unavailable selections and p95 values are `null`. The terminal’s action requires no provider or network access.

The scriptable built-in interface supports `miniperf assistant author`, `diagnose`, and `explain`. `--results PATH` reads a local KPI file. `author --file PATH` validates the existing project. `author --file PATH --content YAML` prints a validated preview; a separate invocation requires `--apply --confirm --base-digest DIGEST` and the same proposed content to apply it. No traffic is generated.

For example, compare the failed assertions on a checkout request with all outcomes and successful requests in the same minute. Replace the scenario name, label and timestamps with values from your KPI file.

```sh
miniperf assistant explain --results artifacts/maxoperf-kpis.ldjson \
  --tier request --filter failed_assertion --scenario-ref checkout --label 'Submit order' \
  --from-ms 1700000000000 --to-ms 1700000060000
```

The same selection works with `diagnose`. Options combine by intersection. Check `results.evidence.filter` in the local JSON output to see the equivalent MCP `results_explain` filter. Only the outcome changes between `explanation.selected`, `explanation.all` and `explanation.passed`.

For a saved file, the CLI, Node.js library and MCP tool also return `evidence.p95`. Use it to check where the selected percentile came from. For example, suppose `binMs` is 80 and `binCount` is 2. Two samples in the selected histogram fell in the 80 ms bin. The `firstWindow` object gives the earliest contributing second and its own `binCount`. Repeat the same query with that window’s `fromMs` and `toMs` and check `summary.rtHist["80"]`. The narrower window can have a different p95.

This citation identifies a histogram bin. It cannot identify an individual request or establish the cause of a slowdown. Missing timing or an unavailable selection yields `evidence.p95: null`. Neither result-sharing flag sends the citation to the model.

| CLI option | MCP filter field | Selection |
| --- | --- | --- |
| `--tier` or `--sample-kind` | `sampleKind` | `transaction` (default), `request` or `step` |
| `--filter` or `--outcome` | `outcome` | `all` (default), `passed`, `failed_assertion` or `failed_error_code` |
| `--scenario-id`, `--scenario-ref` | `scenarioId`, `scenarioRef` | Exact scenario ID and reference, respectively |
| `--executor`, `--label`, `--step-label` | `executor`, `label`, `stepLabel` | Exact matches, including case |
| `--from-ms`, `--to-ms` | `fromMs`, `toMs` | Include the start and exclude the end. Use nonnegative epoch milliseconds divisible by 1000. Omit either bound to leave that side open. |

Use each field once. `--exclude-failed-transactions` is shorthand for `--filter passed`. Both `-tier=request` and `--tier request` work. Use `--label=--example` for a label that starts with two dashes.

## Compare the same samples in Node.js and MCP

Install the library in your project with `npm install @maxoperf/miniperf`. In a Node.js module, pass a workspace directory, a KPI path relative to it and the same filter as MCP. The default response contains `evidence`, `summary` and `explanation`. This read-only operation needs no model or network access.

```js
import { explainResults } from '@maxoperf/miniperf';

const report = await explainResults(
  process.cwd(),
  'artifacts/maxoperf-kpis.ldjson',
  {sampleKind: 'request', outcome: 'passed'},
  {includeResultComparison: true},
);
console.log(report.comparison);
```

For the equivalent MCP call, pass these arguments to `results_explain`.

```json
{
  "path": "artifacts/maxoperf-kpis.ldjson",
  "filter": {"sampleKind": "request", "outcome": "passed"},
  "includeResultComparison": true
}
```

The optional `comparison` object gives the sample kind and outcome, counts and p95 for the selected, all and passed samples, and the selected failure breakdown. `p95DifferenceMs` is all-sample p95 minus passed-only p95. For example, 80 ms minus 15 ms gives 65 ms. If either percentile is missing, the difference is `null`. Only the separate `comparison` field excludes paths, labels, timestamps and free text. Review it before sharing it. The full report includes your file path and filter.

Each KPI file must fit within 1 MiB and 10,000 rows. Keep any associated `miniperf-untimed` file beside the original. A path outside the workspace or invalid filter fails the operation. Correct the path or selection and retry without rerunning the test.

A separate runtime action gate is available for future adapters. It requires an injected scope authorizer and executor, an allowed action kind and a finite action budget; mutating actions also require confirmation. A timeout or interruption after dispatch produces an uncertain receipt, and repeating the same action ID returns that receipt rather than executing again. This gate has only fixture tests: it is not connected to a browser, a model, or the managed runtime receipt system.

The native-model integration test starts a loopback `llama-server` with greedy decoding and a fixed seed. Set `MINIPERF_LLAMA_SERVER` and `MINIPERF_LLAMA_MODEL`, build, then run `node --test test/assistant-local-model.test.mjs`. With llama.cpp b13146 and SmolLM2-135M-Instruct Q4_K_M, the CLI produced a three-iteration JSON edit, validated and explicitly applied it, distinguished assertion failures from error-code failures in two KPI fixtures, and reported the computed p95 of 80 ms. For a selected one-second window the model also returned the computed 65 ms difference between all and passed-only p95. The model file SHA-256 was `2e8040ceae7815abe0dcb3540b9995eaa1fa0d2ca9e797d0a635ae4433c68c2d`. These checks cover one constrained edit and two seeded populations. [Model revision](https://huggingface.co/bartowski/SmolLM2-135M-Instruct-GGUF/tree/09816acd5d99df7be770d85ea30822623dab342c). The client reads the [OpenAI chat-completions streaming format](https://developers.openai.com/api/reference/resources/chat/subresources/completions/streaming-events/).
