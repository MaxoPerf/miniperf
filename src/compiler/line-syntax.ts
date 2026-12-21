import type {AiStepExecutionMode} from './parse-lines.js';

// Keep the hosted editor's wire spelling. Journey YAML uses compile-on-run.
const MODE_RE = /^@(auto|compiled|runtime|compile-on-run|onrun)(?:[ \t]+|$)/i;
export function instruction(text: string) {
  const match = MODE_RE.exec(text);
  const mode = match?.[1].toLowerCase();
  const executionMode = (mode === 'compile-on-run' ? 'onrun' : mode) as AiStepExecutionMode | undefined;
  return { text: match ? text.slice(match[0].length) : text, executionMode };
}

// The delimiter in If value == "Sale: 5": Click #buy is the second colon.
export function splitBlock(text: string): [string, string] | undefined {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const apostrophe = c === "'" && /[\p{L}\p{N}]/u.test(text[i - 1] ?? '');
    if (c === '\\') i++;
    else if (quote) {
      if (c === quote && !(apostrophe && /[\p{L}\p{N}]/u.test(text[i + 1] ?? ''))) quote = '';
    } else if (c === '“') quote = '”';
    else if (c === '"' || (c === "'" && !apostrophe)) quote = c;
    else if (c === ':' && (!text[i + 1] || /\s/.test(text[i + 1])))
      return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
  }
}
