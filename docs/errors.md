# Error codes and safe retries

Start with one question: could the action already have happened? If it could, check its effect on the target before you run it again. MiniPerf does not replay a journey action on its own.

## Sample codes

A failed sample carries the HTTP status when a server answered. Otherwise it carries one of these.

| Code | Meaning | Before you retry |
| --- | --- | --- |
| <a id="step_failed"></a>`STEP_FAILED` | The action failed. A failed assertion also reports `failed_assertion` as its outcome. | Read the step and its evidence, then fix the test or the application. |
| <a id="timed_out"></a>`TIMED_OUT` | A read or a wait passed its deadline. | Safe to run again. Raise the timeout or fix the slow dependency. |
| <a id="uncertain"></a>`UNCERTAIN` | A write, browser action or tool call was interrupted, timed out or cancelled after it was sent. | Check the effect first. |

## Runtime AI reason codes

"No action" and "safe to run again" below cover browser actions and follow-up requests. A step with `ai.tools` may already have completed a tool call before it failed. If a tool writes, check its effect first. A tool call that was interrupted or still running when the step failed is reported as `RUNTIME_AI_ACTION_UNCERTAIN`.

| Code | Meaning | Before you retry |
| --- | --- | --- |
| <a id="runtime_ai_not_authorized"></a>`RUNTIME_AI_NOT_AUTHORIZED` | The run has no permission for runtime decisions. | No action ran. Authorize the provider and budget. |
| <a id="runtime_ai_provider_unavailable"></a>`RUNTIME_AI_PROVIDER_UNAVAILABLE` | The provider could not be reached or failed. | No action ran. Check the endpoint. A request may have been billed. |
| <a id="runtime_ai_provider_refused"></a>`RUNTIME_AI_PROVIDER_REFUSED` | The provider declined to answer. | No action ran. Change the instruction or provider. |
| <a id="runtime_ai_free_allowance_exhausted"></a>`RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED` | The free allowance is used up. | Wait for the reset in the message or choose another provider. |
| <a id="runtime_ai_budget_exceeded"></a>`RUNTIME_AI_BUDGET_EXCEEDED` | The run used its decision budget. | Raise the budget after reviewing the cost. |
| <a id="runtime_ai_call_budget_exceeded"></a>`RUNTIME_AI_CALL_BUDGET_EXCEEDED` | A step used all the follow-up requests in its `allow.calls`. | Raise the limit after reviewing the effects of earlier calls. |
| <a id="runtime_ai_decision_limit"></a>`RUNTIME_AI_DECISION_LIMIT` | One step needed too many decisions. | Split the step or make the instruction more precise. |
| <a id="runtime_ai_overloaded"></a>`RUNTIME_AI_OVERLOADED` | The decision queue of a native driver was full. | No provider call was made. Lower concurrency or raise the limit. |
| <a id="runtime_ai_sampled_out"></a>`RUNTIME_AI_SAMPLED_OUT` | The decision was left out by `sampleRate`. | No provider call was made. The check is skipped. It never counts as a pass, and the run still needs every other check to pass. |
| <a id="runtime_ai_queue_timeout"></a>`RUNTIME_AI_QUEUE_TIMEOUT` | A decision waited too long for a provider slot. | No provider call was made. Lower concurrency. |
| <a id="runtime_ai_timeout"></a>`RUNTIME_AI_TIMEOUT` | The decision passed its deadline before any browser action. | Safe to run again. Check provider latency. |
| <a id="runtime_ai_cancelled"></a>`RUNTIME_AI_CANCELLED` | The run was cancelled before any browser action. | Safe to run again. |
| <a id="runtime_ai_hook_failed"></a>`RUNTIME_AI_HOOK_FAILED` | A decision or inference hook failed. | Fix the hook. Its own effects are yours to check. |
| <a id="runtime_ai_evidence_unavailable"></a>`RUNTIME_AI_EVIDENCE_UNAVAILABLE` | There was no usable page or response to decide on. | No action ran. Check the step before this one. |
| <a id="runtime_ai_invalid_step"></a>`RUNTIME_AI_INVALID_STEP` | The step cannot run as written. | Fix the YAML. Retrying unchanged fails again. |
| <a id="runtime_ai_source_changed"></a>`RUNTIME_AI_SOURCE_CHANGED` | Project files changed during the run. | Review the change, then start a new run. |
| <a id="runtime_ai_target_changed"></a>`RUNTIME_AI_TARGET_CHANGED` | The chosen element or page changed before the action. | No action ran. Wait for the page to settle. |
| <a id="runtime_ai_target_uncertain"></a>`RUNTIME_AI_TARGET_UNCERTAIN` | The model could not pick a target. | No action ran. Name the control more precisely. |
| <a id="runtime_ai_assertion_false"></a>`RUNTIME_AI_ASSERTION_FALSE` | The assertion is false. | A test result, not a fault. Check the application. |
| <a id="runtime_ai_assertion_uncertain"></a>`RUNTIME_AI_ASSERTION_UNCERTAIN` | The model could not judge the assertion. | Ask a question the visible evidence can answer. |
| <a id="runtime_ai_value_unavailable"></a>`RUNTIME_AI_VALUE_UNAVAILABLE` | A read found no value to return. | Check the response and the instruction. |
| <a id="runtime_ai_request_denied"></a>`RUNTIME_AI_REQUEST_DENIED` | The model chose a request outside `allow`. | The request was not sent. Review `allow`. |
| <a id="runtime_ai_request_failed"></a>`RUNTIME_AI_REQUEST_FAILED` | The server answered a follow-up request with an error. | The request was sent. Check its effect. |
| <a id="runtime_ai_action_uncertain"></a>`RUNTIME_AI_ACTION_UNCERTAIN` | A click, type, follow-up request or AI tool call was sent and its result is unknown. | Check the effect first. |
| <a id="runtime_ai_receipt_unconfirmed"></a>`RUNTIME_AI_RECEIPT_UNCONFIRMED` | A managed worker could not confirm the decision receipt, or its reply to the first decision request could not be read, so a decision may exist. MiniPerf reports this code and never `capture_failed` or success. | The action may have run. Check the effect first. |

### AI flow control

These development-build diagnostics cover [AI conditions](https://miniperf.io/library/ref-journey.html#ai-flow-control). A failed check never selects an alternative. Earlier requests, loop bodies and charges may have completed even when the final visit failed.

| Code | Meaning | Next step |
| --- | --- | --- |
| <a id="runtime_ai_control_passed"></a>`RUNTIME_AI_CONTROL_PASSED` | The visit completed, including a valid false or an empty branch. | Read the decision value and skipped paths. No retry needed. |
| <a id="runtime_ai_control_failed"></a>`RUNTIME_AI_CONTROL_FAILED` | A control, its selected steps or its deadline failed. | Check the last receipt and actual effects before repeating any write. |
| <a id="runtime_ai_decision_invalid"></a>`RUNTIME_AI_DECISION_INVALID` | The reply has the wrong shape, type or label. | Return a boolean or one exact declared label for the current observation. |
| <a id="runtime_ai_decision_uncertain"></a>`RUNTIME_AI_DECISION_UNCERTAIN` | The evaluator reports insufficient evidence. The decision stops and neither branch runs. | Clarify the question or wait for better evidence. Never treat uncertainty as false. |
| <a id="runtime_ai_invalid_response"></a>`RUNTIME_AI_INVALID_RESPONSE` | A repeated check did not produce a boolean. | Check the provider contract and remove any string conversion. |
| <a id="runtime_ai_attempts_exhausted"></a>`RUNTIME_AI_ATTEMPTS_EXHAUSTED` | The last allowed check did not finish the wait or loop. | Review the final answer and body count before increasing limits. A final while body may have run. |
| <a id="runtime_ai_unisolated_evidence"></a>`RUNTIME_AI_UNISOLATED_EVIDENCE` | The browser cannot safely isolate sensitive values for this combination of runtime steps. | Separate the steps or use a supported isolated capture with synthetic data. |
| <a id="runtime_ai_browser_failed"></a>`RUNTIME_AI_BROWSER_FAILED` | The native browser program stopped unexpectedly. | Inspect the driver log and check the page for completed actions. |
| <a id="runtime_ai_page_snapshot_failed"></a>`RUNTIME_AI_PAGE_SNAPSHOT_FAILED` | The driver could not read a stable page snapshot. | Check the active window and supported page content. |
| <a id="runtime_ai_mask_overlay_failed"></a>`RUNTIME_AI_MASK_OVERLAY_FAILED` | The browser could not apply the required mask. | Check page restrictions and capture support. Keep masking enabled. |
| <a id="runtime_ai_screenshot_failed"></a>`RUNTIME_AI_SCREENSHOT_FAILED` | The browser could not capture the viewport. | Check the browser session and page readiness. |

## Tool call codes

A failed tool call names one of these codes and never includes text from the peer. Check the tool's effect before you repeat a write.

| Code | Meaning |
| --- | --- |
| <a id="tool_error"></a>`tool_error` | The tool reported failure. |
| `protocol_error` | The server answered with an MCP protocol error. |
| `disconnected` | The connection closed during the call. |
| `timeout` | The call passed its deadline. |
| `invalid_output` | The result did not match the declared output. |

## Project diagnostics

Validation returns these before any traffic. Fix the file and validate again.

| Code | Meaning |
| --- | --- |
| <a id="invalid_step_action"></a>`invalid_step_action` | A step needs exactly one supported action. |
| <a id="invalid_action_sequence"></a>`invalid_action_sequence` | The action list of an instruction names an unknown or misplaced action. |
| <a id="invalid_runtime_action"></a>`invalid_runtime_action` | A runtime AI step asks for something its mode does not allow. |
| <a id="conflicting_yaml_keys"></a>`conflicting_yaml_keys` | One mapping uses both spellings of a key. |
| <a id="dataset_exhausted"></a>`dataset_exhausted` | A dataset has too few rows for the planned users, or ran out of rows during the run. |
| <a id="free_exhausted"></a>`free_exhausted` | The free runtime allowance is used up. |

## Judge outcomes

A step with a `judge` block ends in one of these when it does not pass. See [judge assertions](judge-assertions.md). Only `judge_unavailable` and a `budget_exhausted` caused by a timeout can be tried again.

| Code | Meaning |
| --- | --- |
| <a id="deterministic_precheck_failed"></a>`deterministic_precheck_failed` | A deterministic key on the step failed, so no judge was called. |
| <a id="judge_unavailable"></a>`judge_unavailable` | The judge provider was unavailable or rate limited. |
| <a id="judge_uncertain"></a>`judge_uncertain` | The judge reply was not a valid score. |
| <a id="judge_refused"></a>`judge_refused` | The judge provider refused the evidence. |
| <a id="budget_exhausted"></a>`budget_exhausted` | The cost or time budget ran out before every sample finished, or `max_cost_usd` is set and a call's cost is unknown (fail closed). |
| <a id="score_regression"></a>`score_regression` | The score fell further below the baseline run than `max_score_drop` allows. |

## Inference provider failures

The CLI prints the code and exits 1. See [inference provider extensions](inference-providers.md).

`incompatible_version`, `invalid_request`, `unsupported_operation`, `unauthorized`, `refused`, `limit_exceeded` and `invalid_response` need a change before another attempt. `rate_limited`, `unavailable`, `timeout` and `cancelled` can be tried again. A retried request can be billed again.
