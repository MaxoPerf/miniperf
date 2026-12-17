// Stable anchors in docs/errors.md for the codes users can act on.
const codes = /\b(RUNTIME_AI_[A-Z_]+|STEP_FAILED|TIMED_OUT|UNCERTAIN|invalid_step_action|invalid_action_sequence|invalid_runtime_action|conflicting_yaml_keys|dataset_exhausted|free_exhausted)\b/;
const base = 'https://github.com/MaxoPerf/miniperf/blob/main/docs/errors.md#';
/** The anchor id of a documented error code, as written in docs/errors.md. */
export const errorAnchor = (code: string) => code.toLowerCase();
/** A docs link for the first documented error code in text, if any. */
export function errorDocsLink(text: string): string | undefined {
  const code = codes.exec(text)?.[1];
  return code ? base + errorAnchor(code) : undefined;
}
export const withErrorLink = (text: string) => { const link = errorDocsLink(text); return link ? `${text} (${link})` : text; };
