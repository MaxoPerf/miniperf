/** The `@mode` a line asks for; `auto` or absent inherits the flow or project default. */
export type AiStepExecutionMode = 'auto' | 'compiled' | 'runtime' | 'onrun';

export type AiStepLine = {
  lineId: string;
  text: string;
  transaction: string;
  executionMode?: AiStepExecutionMode;
  /** Block nesting level (0-4, absent == 0). */
  depth?: number;
};

/**
 * Version of the line grammar both editors read: unheaded lines belong to the transaction `Main`, indentation counts only
 * under a line that ends with a colon, and one-line sugar expands to header plus child. 1 = MiniPerf `project import-ai` before
 * it adopted these rules (unnamed block, strict indentation). Bump it with a change to the grammar and to the shared golden fixture.
 */
export const AI_LINES_CONTRACT = 2;

/** `1:`, `Step 2.`, `3)`: the number prefix and its (single-space) separator; `$1` is the indentation before it. */
export const NUMBER_PREFIX_RE = /^(\s*)(?:step\s*)?\d+\s*[:.)][ \t]?/i;
/** The prefix, then the rest of the line. */
const NUMBERED_RE = new RegExp(NUMBER_PREFIX_RE.source + '([^\\r\\n]*)$', 'i');
/** One-line sugar: `Repeat 3 times: scroll down`, `If the banner shows: click Accept`, `Otherwise: x` (colon + whitespace; in an `if` the colon must sit outside double quotes). */
const SUGAR_RE = /^(repeat \d+ times?|otherwise|else):[^\S\r\n]+(\S[^\r\n]*)$/i;
const MODE_RE = /^@(compiled|runtime|onrun)(?:[ \t]+|$)/;
function instruction(text: string) {
  const mode = MODE_RE.exec(text);
  return { text: mode ? text.slice(mode[0].length) : text, executionMode: mode?.[1] as 'compiled' | 'runtime' | 'onrun' | undefined };
}
const IF_RE = /^if\s+\S/i;
const QUOTE_RE = /["\u201c\u201d]/;

/** `If <condition>: <step>`: split at the first colon+whitespace OUTSIDE double quotes (`If the page contains "Sale: 5": click Buy` works; a quote-only colon never splits). */
function splitIfSugar(text: string): [string, string] | null {
  if (!IF_RE.test(text)) return null;
  let quoted = false;
  for (let i = 0; i < text.length - 1; i++) {
    const c = text[i]!;
    if (QUOTE_RE.test(c)) quoted = !quoted;
    else if (c === ':' && !quoted && /\s/.test(text[i + 1]!)) {
      const rest = text.slice(i + 1).trim();
      return rest && i > 3 ? [text.slice(0, i).trim(), rest] : null;
    }
  }
  return null;
}
/** The ONE English block-header shape (a deterministic pre-model check); `otherwise|else` is also the `Otherwise:` matcher. */
export const HEADER_RE = /^(if\b[^\r\n]+|repeat \d+ times?|otherwise|else)[^\S\r\n]*:[^\S\r\n]*(?![\s\S])/i;
export const ELSE_RE = /^(otherwise|else)\s*:\s*$/i;
export const MAX_BLOCK_DEPTH = 4;

const newLineId = () => `L${Math.random().toString(36).slice(2, 10)}`;
const cols = (ws: string) => [...ws].reduce((n, c) => n + (c === '\t' ? 2 : 1), 0);
const leadingWs = (s: string) => /^\s*/.exec(s)![0];

/** An indented line only counts as a child when the line above it ends with `:`. */
export const canIndent = (prevText: string): boolean => prevText.trimEnd().endsWith(':');

/**
 * Raw multi-line text -> intent lines. `# Heading` opens a transaction for the lines after it.
 * Indentation (2 spaces / 1 tab per level, max 4) under a `:`-terminated line becomes `depth`; one-line sugar expands
 * into header + child. A lineId is kept from `existing` when the same (non-blank) position still has the same text; a line
 * whose position moved (a step inserted or deleted above it) keeps the id of the not-yet-used existing
 * line with the identical text, so its guidance / pin / hand edits survive a re-numbering (review r2).
 */
function parseSource(raw: string) {
  const depths: (number | null)[] = [];
  const parsed: (ReturnType<typeof instruction> & { transaction: string; depth: number })[] = [];
  let transaction = 'Main';
  let prev: { text: string; depth: number } | null = null; // previous line of the current transaction
  for (const rawLine of raw.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) { depths.push(null); continue; }
    if (trimmed.startsWith('#')) {
      transaction = trimmed.replace(/^#+\s*/, '').trim() || transaction;
      prev = null;
      depths.push(null);
      continue;
    }
    const m = NUMBERED_RE.exec(rawLine);
    const indent = m ? cols(m[1]!) + cols(leadingWs(m[2]!)) : cols(leadingWs(rawLine));
    const rawText = (m ? m[2]! : rawLine).trim();
    if (!rawText) { depths.push(null); continue; }
    const { text, executionMode } = instruction(rawText);
    let depth = Math.floor(indent / 2);
    if (!prev) depth = 0;
    else if (depth > prev.depth) depth = canIndent(prev.text) ? prev.depth + 1 : prev.depth;
    depth = Math.min(depth, MAX_BLOCK_DEPTH);
    depths.push(depth);
    const sugar = SUGAR_RE.exec(text);
    const split: [string, string] | null = sugar ? [sugar[1]!, sugar[2]!] : splitIfSugar(text);
    const items = split
      ? [
          { text: `${split[0]}:`, depth, executionMode },
          { ...instruction(split[1]), depth: Math.min(depth + 1, MAX_BLOCK_DEPTH) },
        ]
      : [{ text, depth, executionMode }];
    for (const it of items) parsed.push({ ...it, transaction });
    prev = items[items.length - 1]!;
  }
  return { parsed, depths };
}

/** Effective compiler depth for each physical source line; headings and empty lines have no depth. */
export const sourceLineDepths = (raw: string): (number | null)[] => parseSource(raw).depths;

export function parseAiStepLines(raw: string, existing: readonly AiStepLine[] = []): AiStepLine[] {
  const { parsed } = parseSource(raw);
  const ids: (string | undefined)[] = parsed.map(() => undefined);
  const used = new Set<string>();
  // Text + mode before text only: `@runtime X` and `X` share their text, and a line must not take the other one's id.
  const mode = (m?: string) => m ?? 'auto';
  for (const exact of [true, false]) {
    const same = (e: AiStepLine, p: (typeof parsed)[number]) =>
      e.text === p.text && !used.has(e.lineId) && (!exact || mode(e.executionMode) === mode(p.executionMode));
    parsed.forEach((p, i) => {
      const at = existing[i];
      if (ids[i] === undefined && at && same(at, p)) {
        ids[i] = at.lineId;
        used.add(at.lineId);
      }
    });
    parsed.forEach((p, i) => {
      if (ids[i] !== undefined) return;
      const moved = existing.find((e) => same(e, p));
      if (moved) {
        ids[i] = moved.lineId;
        used.add(moved.lineId);
      }
    });
  }
  return parsed.map((p, i) => ({
    lineId: ids[i] ?? newLineId(),
    text: p.text,
    transaction: p.transaction,
    ...(p.depth > 0 ? { depth: p.depth } : {}),
    ...(p.executionMode ? { executionMode: p.executionMode } : {}),
  }));
}

/** Editor text for a set of lines: `# Transaction` headers, then `N: text` indented two spaces per level. */
export function linesToText(lines: Pick<AiStepLine, 'text' | 'transaction' | 'depth' | 'executionMode'>[]): string {
  const out: string[] = [];
  let tx: string | null = null;
  lines.forEach((l, i) => {
    if (l.transaction !== tx && !(tx === null && l.transaction === 'Main')) out.push(`# ${l.transaction}`);
    tx = l.transaction;
    const annotation = l.executionMode && l.executionMode !== 'auto' ? `@${l.executionMode}${l.text ? ' ' : ''}` : '';
    out.push(`${i + 1}: ${'  '.repeat(l.depth ?? 0)}${annotation}${l.text}`);
  });
  return out.join('\n');
}

/** Typed text re-rendered in canonical form (sugar expanded, numbering and indentation normalised); stable on re-parse. */
export const normalizeLinesText = (raw: string, existing: readonly AiStepLine[] = []): string => linesToText(parseAiStepLines(raw, existing));

/** Structured-caller guard: depth must be 0 on a transaction's first line and rise at most one level per line. */
export function depthSequenceError(lines: { depth?: number; transaction?: string }[]): string | undefined {
  let prev: { depth: number; transaction?: string } | null = null;
  for (const l of lines) {
    const d = l.depth ?? 0;
    const first = !prev || prev.transaction !== l.transaction;
    if (d > (first ? 0 : prev!.depth + 1)) return 'depth must follow the previous line (at most +1)';
    prev = { depth: d, transaction: l.transaction };
  }
  return undefined;
}
