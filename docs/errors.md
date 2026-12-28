# Error codes

Start with one question: could the action already have happened? If it could, check its effect on the target before you run it again. MiniPerf does not replay a journey action on its own.

## Sample codes

A failed sample carries the HTTP status when a server answered. Otherwise it carries one of these.

| Code | Meaning | Before you retry |
| --- | --- | --- |
| <a id="step_failed"></a>`STEP_FAILED` | The action failed. A failed assertion also reports `failed_assertion` as its outcome. `Unknown variable: order` means that no earlier step set `order`. | Read the step and its evidence, then fix the test or the application. Set a variable before the step that reads it. |
| <a id="timed_out"></a>`TIMED_OUT` | A read or a wait passed its deadline, or a browser action waited for its target and was never sent. | Safe to run again, except a gRPC `DEADLINE_EXCEEDED` on a non-idempotent method or a WebSocket deadline after a send, which are `UNCERTAIN`. Raise the timeout (`browser.timeout` for a browser action) or fix the target or the slow dependency. |
| <a id="uncertain"></a>`UNCERTAIN` | A write, browser action or tool call was interrupted, timed out or cancelled after it was sent. | Check the effect first. |

## Did the action run?

The classification applies to the native journey browser, HTTP, protocol, tool and connect paths. Adapters (JMeter, k6 HTTP and browser, Gatling, Locust) report their own outcomes.

| Outcome | Code | Did it run? | Do |
| --- | --- | --- | --- |
| Not sent: target missing, hidden, disabled, not editable, or covered or moving | `TIMED_OUT` | No | Run again. Fix the target or raise `browser.timeout`. |
| Sent, result lost | `UNCERTAIN` | Maybe | Check the effect in the application, then run again. |
| Runtime AI could not choose or judge | `RUNTIME_AI_TARGET_UNCERTAIN`, `RUNTIME_AI_ASSERTION_UNCERTAIN`, `RUNTIME_AI_DECISION_UNCERTAIN` | No | Name the control or ask a checkable question. |

A browser action that was not sent reports `Browser <action>: timed out after <N>ms waiting for the target (<reason>). The <action> was not sent; safe to run again. Raise browser.timeout or fix the target.` The reason is `not found`, `hidden`, `disabled`, `not editable` or `covered or moving`. A sent action reports `Browser <action>: outcome uncertain. Check effects before retrying.` Tests: `test/journey-uncertain-browser.test.mjs`.

### Cases that stay uncertain

When MiniPerf cannot tell whether the target applied a write, it keeps `UNCERTAIN`. These cases are deliberate:

- A browser click or fill that times out after its pre-check passed. A timeout on an array target (`locators`) keeps the generic `Browser <action>: timed out after <N>ms` text with no reason, but only for `click`, `doubleClick`, `contextClick`, `download`, `type`, `typeSecret`, `editContent` and a `waitFor` of `clickable` or `notclickable`. Any other action with an array target gets the reason text. A healed element later found not actionable behaves as before. Tests: `test/journey-uncertain-browser.test.mjs`.
- An HTTP write whose abort lands in the tick the request is issued, a POST reset after the body, or a POST aborted after the server read it. A reset GET, HEAD, OPTIONS or TRACE is an error, and a refused POST connection did not run. Tests: `test/journey-uncertain-producers.test.mjs`.
- A WebSocket close with code 1006 after a send. A WebSocket aborted after a send. A gRPC `UNAVAILABLE`, `INTERNAL`, `UNKNOWN`, `CANCELLED`, `DEADLINE_EXCEEDED` or abort on a non-idempotent method after the connection was made. An idempotent method (`NO_SIDE_EFFECTS` or `IDEMPOTENT`) is not uncertain: an abort or deadline there is a plain error or `TIMED_OUT`. Tests: `test/journey-uncertain-producers.test.mjs`.
- A request in flight when the run is cancelled. A runtime AI follow-up that fails after it was sent, or whose response is too large, reports `RUNTIME_AI_ACTION_UNCERTAIN`. A follow-up to a refused connection reports `RUNTIME_AI_REQUEST_FAILED` instead. Tests: `test/journey-uncertain-producers.test.mjs`.
- A native driver still running when the drain grace ends gives one uncertain sample. Tests: `test/journey-uncertain-producers.test.mjs`.
- A connect POST that was lost, or a tool write lost mid-call. Only a peer that answers `InvalidParams` or `MethodNotFound` counts as not run, and the audit line shows `error`. A tool result that fails its declared output schema, or has none when one is declared, ran, so the audit line shows `uncertain`. Tests: `test/journey-uncertain-producers.test.mjs`.
- A tool call still open when the step ends, or whose outcome was lost, turns a failed step into `ACTION_UNCERTAIN`. An uncertain assertion, target or decision verdict ends as outcome `uncertain` through its `_UNCERTAIN` code, and no action ran. Tests: `test/journey-uncertain-producers.test.mjs`.

Every producer is listed with its proving test in `test/journey-uncertain-registry.test.mjs`. The CLI output for these codes is covered by `test/journey-uncertain-cli.test.mjs`.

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
| <a id="runtime_ai_evidence_unavailable"></a>`RUNTIME_AI_EVIDENCE_UNAVAILABLE` | There was no usable page or response to decide on. | No action ran. Check the step before this one. A compiled page condition also stops here when its text is not found and the page shows a frame, because the frame could hold it. |
| <a id="runtime_ai_invalid_step"></a>`RUNTIME_AI_INVALID_STEP` | The step cannot run as written. | Fix the YAML. Retrying unchanged fails again. |
| <a id="runtime_ai_source_changed"></a>`RUNTIME_AI_SOURCE_CHANGED` | Project files changed during the run. | Review the change, then start a new run. |
| <a id="runtime_ai_target_changed"></a>`RUNTIME_AI_TARGET_CHANGED` | The chosen element or page changed before the action. A check looks again first, up to three times. | No action ran. Wait for the page to settle. |
| <a id="runtime_ai_target_uncertain"></a>`RUNTIME_AI_TARGET_UNCERTAIN` | The model could not pick a target. | No action ran. Name the control more precisely. |
| <a id="runtime_ai_assertion_false"></a>`RUNTIME_AI_ASSERTION_FALSE` | The assertion is false. | A test result, not a fault. Check the application. |
| <a id="runtime_ai_assertion_uncertain"></a>`RUNTIME_AI_ASSERTION_UNCERTAIN` | The model could not judge the assertion. | Ask a question the visible evidence can answer. |
| <a id="runtime_ai_value_unavailable"></a>`RUNTIME_AI_VALUE_UNAVAILABLE` | A read found no value to return. | Check the response and the instruction. |
| <a id="runtime_ai_request_denied"></a>`RUNTIME_AI_REQUEST_DENIED` | The model chose a request outside `allow`. | The request was not sent. Review `allow`. |
| <a id="runtime_ai_request_failed"></a>`RUNTIME_AI_REQUEST_FAILED` | The server answered a follow-up request with an error, or the connection was refused. | An error answer means the request was sent, so check its effect. A refused connection never ran, so run again. |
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
| <a id="runtime_ai_attempts_exhausted"></a>`RUNTIME_AI_ATTEMPTS_EXHAUSTED` | The last allowed check did not finish the wait or loop. | Review the final answer and body count before increasing limits. A final while body may have run. |
| <a id="runtime_ai_unisolated_evidence"></a>`RUNTIME_AI_UNISOLATED_EVIDENCE` | The browser cannot safely isolate sensitive values for this combination of runtime steps. | Separate the steps or use a supported isolated capture with synthetic data. |
| <a id="runtime_ai_browser_failed"></a>`RUNTIME_AI_BROWSER_FAILED` | The native browser program stopped unexpectedly. | Inspect the driver log and check the page for completed actions. |
| <a id="runtime_ai_page_snapshot_failed"></a>`RUNTIME_AI_PAGE_SNAPSHOT_FAILED` | The driver could not read a stable page snapshot. | Check the active window and supported page content. |
| <a id="runtime_ai_mask_overlay_failed"></a>`RUNTIME_AI_MASK_OVERLAY_FAILED` | The browser could not apply the required mask. | Check page restrictions and capture support. Keep masking enabled. |
| <a id="runtime_ai_screenshot_failed"></a>`RUNTIME_AI_SCREENSHOT_FAILED` | The browser could not capture the viewport. | Check the browser session and page readiness. |

<a id="runtime_ai_invalid_response"></a>The code for a repeated check without a boolean answer was removed and no run reports it. Use the reason code that the failed visit records.

## Check runtime AI step outcomes

A runtime AI step takes a fresh masked viewport and DOM/ARIA observation, asks the provider for one typed decision and applies it locally. Typed text and variable reads never leave the runner. Element references only work for the observation that issued them. Each step writes one receipt with the original `invocationId`, the outcome and a reason code, even when recording is off. Receipts contain timings (`aiMs`, `actionMs`, `driverMs`, `appMs`) and no pixels, typed text or page values.

```yaml
- ai:
    mode: runtime
    action: assert   # act, type, read or assert
    instruction: The cart total is visible and no error banner is shown.
```

| Reason code | Outcome | What to do |
| --- | --- | --- |
| `RUNTIME_AI_ASSERTION_FALSE` | assertion failed | The page does not match the instruction. Fix the application or the instruction. |
| `RUNTIME_AI_EVIDENCE_UNAVAILABLE` | operational failure | The screenshot could not be captured or exceeded 2 MiB. Reduce the viewport or page weight. No provider call is made. |
| `RUNTIME_AI_PROVIDER_UNAVAILABLE` | operational failure | The provider failed or returned an invalid decision. Check credentials and provider status. |
| `RUNTIME_AI_PROVIDER_REFUSED` | operational failure | The provider declined to answer. No action ran. Change the instruction or provider. |
| `RUNTIME_AI_TARGET_CHANGED` | operational failure | The page changed or a reference came from an older observation. Nothing was clicked. |
| `RUNTIME_AI_ACTION_UNCERTAIN` | operational failure | A click or type may have applied. It is never replayed. Check the application state. |
| `RUNTIME_AI_CANCELLED` | operational failure | The run stopped before the decision finished. |

The [runtime AI reason codes](#runtime-ai-reason-codes) table lists every other runtime AI code, including uncertain verdicts, budgets and limits.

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
| <a id="criterion_target"></a>`criterion_target` | A journey rule names a label nothing in the file can carry, or an `rc` rule has no request to read. `check`, `plan`, `compile`, `run` and `ci` fail. A managed run of a stored project warns. |
| <a id="invalid_criterion"></a>`invalid_criterion` | A journey rule cannot be read or uses something journeys do not support, such as `optional` or the `concurrency` subject. Every such rule is listed at its line. Nothing is sent. |
| <a id="invalid_label"></a>`invalid_label` | A label refers to a secret, to a dataset that is not declared or to a name that nothing sets. Nothing is sent. Write `$${name}` to show the text itself. |
| <a id="reserved_variable"></a>`reserved_variable` | A variable has a name that MiniPerf uses itself, such as `data`, `env` or `step`. Choose another name. |
| <a id="unknown_key"></a>`unknown_key` | A key is not read. `check`, `plan`, `compile`, `run` and `ci` fail. A managed run of a stored project warns. |
| <a id="invalid_request"></a>`invalid_request` | A `request` has an unknown field or an unusable value. Nothing is sent. |
| <a id="invalid_profile"></a>`invalid_profile` | A profile sets `execution`, `scenarios` or `reporting`. Profiles set config values only. |
| <a id="comment_cut"></a>`comment_cut` | Text after `#` in a step was read as a comment. Quote the step to keep it. |
| <a id="invalid_action_sequence"></a>`invalid_action_sequence` | The action list of an instruction names an unknown or misplaced action. |
| <a id="invalid_runtime_action"></a>`invalid_runtime_action` | A runtime AI step asks for something its mode does not allow. |
| <a id="conflicting_yaml_keys"></a>`conflicting_yaml_keys` | One mapping uses both spellings of a key. |
| <a id="dataset_exhausted"></a>`dataset_exhausted` | A dataset has too few rows for the planned users, or ran out of rows during the run. |
| <a id="free_exhausted"></a>`free_exhausted` | The free runtime allowance is used up. |

## Compiler in a program

[The compiler used from a program](https://miniperf.io/library/ref-utilities.html#use-the-compiler-in-your-program) gives these. Nothing was written. Fix the input and call again.

| Code | Meaning |
| --- | --- |
| <a id="file_missing"></a>`file_missing` | `lockFor` needs the bytes of a file that a step names. Pass it in `inputs`. |
| <a id="not_hosted"></a>`not_hosted` | `lockFor` was given a project with tools or plugin files, which are read from the machine that runs the test. Use `miniperf compile` there. |
| <a id="flow_cycle"></a>`flow_cycle` | `compileLines` gives this reason for a line that calls a flow which uses itself. Remove the loop between the flows. |

## Judge outcomes

A step with a `judge` block ends in one of these when it does not pass. See [judge assertions](judge-assertions.md). Only `judge_unavailable` and a `budget_exhausted` caused by a timeout can be tried again.

| Code | Meaning |
| --- | --- |
| <a id="judge_unavailable"></a>`judge_unavailable` | The judge provider was unavailable or rate limited. |
| <a id="judge_uncertain"></a>`judge_uncertain` | The judge reply was not a valid score. |
| <a id="judge_refused"></a>`judge_refused` | The judge provider refused the evidence. |
| <a id="budget_exhausted"></a>`budget_exhausted` | The cost or time budget ran out before every sample finished, or `max_cost_usd` is set and a call's cost is unknown (fail closed). |
| <a id="score_regression"></a>`score_regression` | The score fell further below the baseline run than `max_score_drop` allows. |

<a id="deterministic_precheck_failed"></a>The code for a failed check before judging was removed. A failed `status` or other deterministic key on a judged step now fails as an ordinary HTTP assertion, and no judge is called.

## Inference provider failures

The CLI prints the code and exits 1. See [inference provider extensions](inference-providers.md).

`incompatible_version`, `invalid_request`, `unsupported_operation`, `unauthorized`, `refused`, `limit_exceeded` and `invalid_response` need a change before another attempt. `rate_limited`, `unavailable`, `timeout` and `cancelled` can be tried again. A retried request can be billed again.

## Source and lock

Your YAML is the source. `miniperf compile` writes `NAME.lock.yaml` beside it with the actions the AI chose, and `run --frozen` replays only the lock. Nothing is chosen at run time and no provider is called.

## Recover from a stale lock

Run these commands from the directory containing `examples`. They copy a small project, compile it and change one of its files. The first compile needs an [AI provider](../site/guides/choose-provider.md#set-your-ai-provider-once).

The file [`guidance.yaml`](../examples/api/journey/guidance.yaml):

<!-- file: examples/api/journey/guidance.yaml -->
```yaml
# Trace instructions from the workspace into a flow
# Workspace guidance comes from style.md. The project requests English, the
# scenario selects the catalog and the call requests one copy. The call sets
# compiled mode for reserve.yaml.
version: 1
workspace:
  directives: [{file: style.md}]
  ai: {mode: auto}
directives: [Use English]
scenarios:
  reader:
    directives: [Use the catalog]
    steps:
      - go: http://127.0.0.1:41417/record
      - id: first
        use: ./reserve.yaml
        mode: compiled
        directives: [Reserve one copy]
```

```sh
mkdir /tmp/stale-demo
cp examples/api/journey/guidance.yaml examples/api/journey/reserve.yaml examples/api/journey/style.md /tmp/stale-demo/
cd /tmp/stale-demo
miniperf compile guidance.yaml
echo '# changed' >> style.md
miniperf run guidance.yaml --frozen --json
```

The first command prints `Compiled 3 steps`. The last exits 1 and prints `frozen compilation lock dependency drift (changed style.md)`. It names the stale steps and the position in the source. No traffic was sent. Recompile, review the new lock diff, then run again. A frozen run never silently recompiles.

## Recover from quota exhaustion

When a free allowance or budget runs out the decision stops before any browser action. See the codes `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED`, `RUNTIME_AI_BUDGET_EXCEEDED` and `RUNTIME_AI_CALL_BUDGET_EXCEEDED` in [the error table](#runtime-ai-reason-codes). Wait for the reset in the message, choose another provider with `--runtime-provider`, or raise the budget after reviewing the cost.

Tests: `RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED` in `test/journey-runtime.test.mjs`, `RUNTIME_AI_BUDGET_EXCEEDED` in `test/journey-cli.test.mjs`, `RUNTIME_AI_CALL_BUDGET_EXCEEDED` in `test/http-runtime-actions.test.mjs`.

## Recover from an uncertain action

`RUNTIME_AI_TARGET_UNCERTAIN` and `RUNTIME_AI_ASSERTION_UNCERTAIN` mean no action ran. Name the control more precisely, or ask a question the visible evidence answers. `RUNTIME_AI_ACTION_UNCERTAIN` and `RUNTIME_AI_RECEIPT_UNCONFIRMED` mean an action may have run. Check the effect in the application before retrying. A follow-up to a refused connection is `RUNTIME_AI_REQUEST_FAILED` and did not run. [Did the action run?](#did-the-action-run) has the table and the cases that stay uncertain.

Tests: `RUNTIME_AI_TARGET_UNCERTAIN` in `test/http-runtime-actions.test.mjs`, `RUNTIME_AI_ASSERTION_UNCERTAIN` in `test/http-journey-runtime.test.mjs`, `RUNTIME_AI_ACTION_UNCERTAIN` in `test/http-runtime-actions.test.mjs`, `RUNTIME_AI_RECEIPT_UNCONFIRMED` in `test/journey-api-broker.test.mjs`. Browser and producer cases: `test/journey-uncertain-browser.test.mjs`, `test/journey-uncertain-producers.test.mjs`, `test/journey-uncertain-registry.test.mjs`, `test/journey-uncertain-cli.test.mjs`.

## Missing capability

Check a provider before you rely on it: `miniperf ai probe --provider NAME --check compile --json` previews the capability check without calling the provider, and [provider setup](../site/guides/choose-provider.md#set-your-ai-provider-once) shows how to choose another one.

A provider plugin without the needed operation fails with `unsupported_operation` before any request. Test: `test/journey-provider-plugin.test.mjs`.

## Privacy and guest limits

Runtime AI sees a masked screenshot and element names; text that holds a masked value is blacked out. Visible private content can survive masking, so use a target you control. A guest tunnel shows visitors a warning page and the tunnel service can see requests; use a named tunnel token for anything sensitive ([tunnels](connect.md)). Details: [runtime AI evidence](journeys.md).

The free runtime AI allowance is daily and shared by browser and API decisions. A run needs a budget that covers every planned runtime call, and both the budget and the call count are at most 30 ([free allowance](../site/guides/free-runtime.md#check-http-responses-with-the-same-free-allowance)).
