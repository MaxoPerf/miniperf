# Live-provider evaluations, 2026-12-15

Owner authorization: "you can run live evals" with no spend cap. Worktree `mp-fx56`, branch `fix56/live-evals`, built from `a3ccc42`. Credentials were loaded by variable name only (`LOADRIGO_DEEPSEEK_API_KEY`, `LOADRIGO_OPENROUTER_API_KEY`, copied to `DS_KEY` and `OR_KEY` and passed with `--api-key-env`). Only synthetic fixtures were sent: a local demo shop page, a synthetic KPI file and generated probe tiles. The host was under load average 80-110 during the run, so browser steps were slow.

Providers: DeepSeek `deepseek-chat` at `https://api.deepseek.com/v1`, and OpenRouter at `https://openrouter.ai/api/v1` with `openai/gpt-4o` and `openai/gpt-4o-mini`, both through `--provider byo`.

Policy: anything that did not run is `skipped`, never `passed`.

| # | Eval | Provider and model | Result |
| --- | --- | --- | --- |
| 1 | `ai probe --check streaming --send` | DeepSeek chat | passed (625 ms) |
| 2 | `ai probe --check compile` | DeepSeek chat | passed |
| 3 | `ai probe --check tools` | DeepSeek chat | passed |
| 4 | `ai probe --check runtime-tools` | DeepSeek chat | passed (text-only model; the check still passed) |
| 5 | `ai probe --check parallel` | DeepSeek chat | passed |
| 6 | `ai probe --check auth` (negative control with invalid key) | DeepSeek chat | passed, `credentialRequired: true` |
| 7 | `ai probe --check cancel` | DeepSeek chat | not_observed: reply arrived before the 500 ms cancel. Cancellation is not verified here. Treated as skipped |
| 8 | `ai probe --check vision` | DeepSeek chat | skipped: provider has no vision, host reports `unsupported_operation` before any request |
| 9 | `ai probe --check streaming` | OpenRouter gpt-4o-mini | first run FAILED `invalid_response` (defect, fixed; see below), passed after the fix |
| 10 | `ai probe --check streaming` | OpenRouter gpt-4o | passed after the fix |
| 11 | `ai probe --check vision` | OpenRouter gpt-4o-mini | passed |
| 12 | `ai probe --check cancel` | OpenRouter gpt-4o-mini | passed (cancelled in flight, 514 ms) |
| 13 | `ai probe --check runtime-tools` | OpenRouter gpt-4o | passed (4.1 s) |
| 14 | `ai probe --check runtime-tools` | OpenRouter gpt-4o-mini | failed `invalid_response`: the model gave a wrong verdict on the identical-pixels control. This is the check doing its job and the model failing it. Not diagnosed to the wire level |
| 15 | `ai probe` vision, runtime-tools, cancel, streaming | OpenRouter `google/gemini-2.0-flash-001`, `anthropic/claude-3.5-haiku` | unavailable (HTTP error from OpenRouter, slug not served); not certified |
| 16 | `assistant author --send --approve-digest` | DeepSeek chat | passed |
| 17 | `assistant explain --send --approve-digest` | DeepSeek chat | passed |
| 18 | `assistant diagnose --results kpi.ldjson --include-result-summary --send` | DeepSeek chat | passed on 9 of 10 runs. One run exited 13 with `Detected unsettled top-level await` after the answer was cut mid-sentence, at load ~95. Not reproduced in 9 further runs or in a stalled-stream fixture. Unexplained, open |
| 19 | `assistant explain` through a plugin provider (`examples/inference-provider`, `--plugin local-inference-provider --provider example:chat`) | DeepSeek chat | passed, digest flow honoured |
| 20 | API request-intent compile (`compile --executor k6 --compile-provider byo`, two `ai: {action: request}` steps) | DeepSeek chat | passed; `api.intent-lock.json` recorded both requests with exact URLs and status 200 |
| 21 | Browser journey `compile --live --evaluate-runtime --share-page` (compile: click link by role and name; runtime: assert green PAID banner from a masked screenshot) | compile DeepSeek chat, runtime OpenRouter gpt-4o | passed (compile receipt `assertion_passed`, aiMs 1394 to 1854) |
| 22 | Same, negative control (asserts a red REFUNDED banner that is not on the page) | same | passed as a failure: `RUNTIME_AI_ASSERTION_FALSE`, exit 1 |
| 23 | `run --frozen` replay with a live runtime provider | OpenRouter gpt-4o | passed on the second run; the first run returned the host's `RUNTIME_AI_PROVIDER_UNAVAILABLE`, which the host maps from a model verdict of `uncertain` |
| 24 | Same compile with `--runtime-stream --compile-stream` | DeepSeek chat plus OpenRouter gpt-4o | 2 of 3 passed; 1 of 3 `RUNTIME_AI_ASSERTION_UNCERTAIN` (model verdict, host failed loud) |

## Defect found and fixed

OpenRouter ends a streamed completion with one more frame after the stop frame. That frame repeats `choices:[{delta:{content:""},finish_reason:"stop"}]` and adds `usage`. `streamedReply` only skipped a trailing usage frame with an empty `choices` array, so every streamed compile, probe or runtime call through OpenRouter failed with `invalid_response`. The OpenAI-style frame is still accepted. A trailing frame that carries content, a refusal or tool calls, or lacks `finish_reason: stop`, still fails.

- Test first: `test/journey-streaming.test.mjs`, "streaming accepts a trailing usage frame that repeats an empty stop choice and rejects trailing content". It failed before the change and passes after it.
- Fix: `src/journey/provider.ts`.
- Verified live: eval 9 and 10 before and after.
- Suites run: `test/journey-streaming.test.mjs`, `test/journey-provider.test.mjs`, `test/journey-provider-matrix.test.mjs`: 44 passed, 0 failed.

## Not run (skipped)

- Installed agent CLIs `codex`, `claude`, `agy`, `cursor-agent`: present on this host but they use the owner's subscription logins, not the two authorized API keys. Skipped, so the TASK-1941 H1 receipts for those four remain open.
- Expired-credential and rate-limit controls against a real provider: the `auth` check covered only the invalid-key control (eval 6). Rate limit not provoked.
- Disconnect-after-dispatch and offline controls: not run live.
- Managed hosted live provider (TASK-1954 SUBTASK-09, TASK-1942 managed preview): needs a preview deployment, not run.
- API correlation AI proposals (TASK-1954 SUBTASK-04) with a live provider: not run.
- Windows process-tree cleanup: needs a Windows runner.

## Spend

Roughly 100 small requests. DeepSeek probes and assistant calls are fractions of a cent. OpenRouter gpt-4o and gpt-4o-mini calls (vision tiles, four masked screenshots per run, about 12 runs) are estimated at well under 0.50 USD in total. No provider usage dashboard was read, so the figure is an estimate.

## Claude CLI runtime tools, rerun 2026-12-16

`miniperf ai probe --provider claude --check runtime-tools --send --json` with Claude Code 2.1.346 on Linux, built at a24d3df: 8 of 8 runs passed (7.3 to 8.4 s). An earlier build (40a7fef), from before the runtime decision prompt fix in 90cf878, returned `invalid_response` without calling the tool. Other adapters and operating systems were not rerun.
