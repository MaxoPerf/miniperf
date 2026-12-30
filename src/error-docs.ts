// Stable anchors in docs/errors.md for the codes users can act on.
const codes = /\b(RUNTIME_AI_[A-Z_]+|STEP_FAILED|TIMED_OUT|UNCERTAIN|invalid_step_action|invalid_action_sequence|invalid_runtime_action|conflicting_yaml_keys|dataset_exhausted|free_exhausted)\b/;
const base = 'https://github.com/MaxoPerf/miniperf/blob/main/docs/errors.md#';
/** The anchor id of a documented error code, as written in docs/errors.md. */
export const errorAnchor = (code: string) => code.toLowerCase();
/** A docs link for the first documented error code in text, if any. */
export function errorDocsLink(text: string): string | undefined {
  const code = errorCode(text);
  return code ? base + errorAnchor(code) : undefined;
}
export const withErrorLink = (text: string) => { const link = errorDocsLink(text); return link ? `${text} (${link})` : text; };
const named = ['STEP_FAILED','TIMED_OUT','UNCERTAIN','invalid_step_action','invalid_action_sequence','invalid_runtime_action','conflicting_yaml_keys','dataset_exhausted','free_exhausted'];
const runtimeAi = ['ACTION_UNCERTAIN','ASSERTION_FALSE','ASSERTION_UNCERTAIN','ATTEMPTS_EXHAUSTED','BROWSER_FAILED','BUDGET_EXCEEDED','CALL_BUDGET_EXCEEDED','CANCELLED',
  'CONTROL_FAILED','CONTROL_PASSED','DECISION_INVALID','DECISION_LIMIT','DECISION_UNCERTAIN','EVIDENCE_UNAVAILABLE','FREE_ALLOWANCE_EXHAUSTED','HOOK_FAILED','INVALID_RESPONSE','INVALID_STEP',
  'MASK_OVERLAY_FAILED','NOT_AUTHORIZED','OVERLOADED','PAGE_SNAPSHOT_FAILED','PROVIDER_REFUSED','PROVIDER_UNAVAILABLE','QUEUE_TIMEOUT','RECEIPT_UNCONFIRMED','REQUEST_DENIED',
  'REQUEST_FAILED','SAMPLED_OUT','SCREENSHOT_FAILED','SOURCE_CHANGED','TARGET_CHANGED','TARGET_UNCERTAIN','TIMEOUT','UNISOLATED_EVIDENCE','VALUE_UNAVAILABLE'];
/** The codes that usage data may name. The pattern above also accepts invented words after `RUNTIME_AI_`; those are sent as `other`. */
export const knownErrorCodes: ReadonlySet<string> = new Set([...named, ...runtimeAi.map(word => 'RUNTIME_AI_' + word)]);
/** The first documented error code in text, as written. */
export const errorCode = (text: string): string | undefined => codes.exec(text)?.[1];
