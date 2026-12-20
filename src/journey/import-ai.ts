import { z } from 'zod';
import { locators } from './twin.js';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import {parseArgs} from '../cli-options.js';
import {MAX_BLOCK_DEPTH, NUMBER_PREFIX_RE} from '../compiler/parse-lines.js';
import { stringify } from 'yaml';
import { condition } from './conditions.js';
import { assertSafePrompt, literalCredential, unsafeInput } from './compile.js';
import { readUse } from './flows.js';
import { publish } from './starter.js';

type Step = Record<string, unknown>;
type Frame = { body: Step[]; line: number };
const limit = 1_048_576;
function fail(line: number, reason: string): never {
  throw Error('AI instructions line ' + line + ': ' + reason);
}

// The delimiter in If value == "Sale: 5": Click #buy is the second colon.
function splitBlock(text: string) {
  let quote = '';
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const apostrophe = c === "'" && /[\p{L}\p{N}]/u.test(text[i - 1] ?? '');
    if (quote) {
      if (c === '\\') i++;
      else if (c === quote && !(apostrophe && /[\p{L}\p{N}]/u.test(text[i + 1] ?? ''))) quote = '';
    } else if (c === '"' || (c === "'" && !apostrophe)) quote = c;
    else if (c === ':' && (!text[i + 1] || /\s/.test(text[i + 1])))
      return [text.slice(0, i).trim(), text.slice(i + 1).trim()];
  }
  return [];
}

const editorLine = z.strictObject({
  lineId: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  text: z
    .string()
    .trim()
    .min(1)
    .max(2000)
    .regex(/^[^\0\r\n]+$/),
  transaction: z.string().trim().min(1).max(2000).optional(),
  depth: z.number().int().min(0).max(MAX_BLOCK_DEPTH).optional(),
  // onrun is MaxoPerf's "compiled at start" and applies to Use lines only.
  executionMode: z.enum(['auto', 'runtime', 'compiled', 'onrun']).optional(),
  guidance: z.array(z.string().trim().min(1).max(500)).max(10).optional(),
  pin: locators.optional(),
  skip: z.literal(false).optional(),
  reset: z.literal(false).optional(),
  scenarioId: z.string().min(1).max(128).optional(),
  answers: z.array(z.never()).max(0).optional(),
});
export type AIEditorLine = z.input<typeof editorLine>;

/** Import a single expanded editor scenario. Never discard unknown metadata. */
export function importAIEditorLines(input: readonly AIEditorLine[]) {
  if (!Array.isArray(input) || input.length > 10000) fail(1, 'Expected at most 10000 editor rows.');
  return convert(input);
}

/** Pure source conversion. No dependency reads, inference or browser actions. */
export function importAIInstructions(raw: string) {
  if (Buffer.byteLength(raw) > limit || raw.includes('\0')) fail(1, 'Use a UTF-8 document up to 1 MiB.');
  const { yaml, lines } = convert(raw);
  return { yaml, lines };
}

// Headers whose indented body describes one page script instead of native steps. These need a body.
const scriptHeader = /^((for\s*each|for every|while|repeat until)\b.+|(?:(?:run|use) )?javascript)\s*:$/i;
// As in the hosted compiler, every other indented colon block is a script too, unless it is a native header.
const nativeHeader = /^(?:@(?:runtime|compiled)\s+)?(?:(?:if|else|otherwise)\b|repeat\b.*\btimes?\s*:)/i;
type Source = { text: string; depth: number; line: number; row?: AIEditorLine };

function convert(input: string | readonly AIEditorLine[]) {
  const steps: Step[] = [];
  const lines: { line: number; id: string }[] = [];
  const separators: { line: number; id: string; parentId: string }[] = [];
  const occurrences = new Map<string, number>();
  const frames: Frame[] = [{ body: steps, line: 1 }];
  function close(depth: number) {
    while (frames.length > depth + 1) {
      const ended = frames.pop()!;
      if (!ended.body.length) fail(ended.line, 'Expected an indented body.');
    }
  }
  function append(text: string, depth: number, line: number, row?: AIEditorLine) {
    if (depth > MAX_BLOCK_DEPTH || !frames[depth]) fail(line, 'Indent only under a block, at most four levels.');
    if (text.length > 8192 || lines.length >= 10000)
      fail(line, 'Split long instructions into smaller projects.');
    const body = frames[depth].body;
    const prefix = row ? null : /^@(runtime|compiled|onrun)\s+(.+)$/i.exec(text);
    const requested = row?.executionMode ?? prefix?.[1].toLowerCase();
    // Auto inherits the flow or project default, so it is never written.
    const mode = requested === 'auto' ? undefined : requested;
    const guidance = row?.guidance ?? [];
    for (const entry of guidance) assertSafePrompt(entry, 'AI instructions line ' + line);
    const metadata = guidance.length ? { directives: guidance } : {};
    const instruction = prefix?.[2] ?? text;
    if (instruction.startsWith('@')) fail(line, 'Expected @compiled, @runtime or @onrun followed by an instruction.');
    if (/^(if|repeat|else|otherwise)\b/i.test(instruction)) {
      if (row?.pin || guidance.length || (mode && !(mode === 'runtime' && /^if\s/i.test(instruction))))
        fail(line, 'Put the mode on an action inside the block.');
      const [header, child] = splitBlock(instruction);
      if (!header) fail(line, 'End the block header with a colon.');
      const nested: Step[] = [];
      const repeat = /^repeat\s+([1-9]\d*)\s+times?$/i.exec(header);
      if (/^(else|otherwise)$/i.test(header)) {
        const prior = body.at(-1);
        if (!prior || !Object.hasOwn(prior, 'if') || prior.else)
          fail(line, 'Expected a matching If at this depth.');
        if (row) separators.push({ line, id: row.lineId, parentId: String(prior.id) });
        prior.else = nested;
      } else if (repeat && Number.isSafeInteger(Number(repeat[1]))) {
        body.push({ id: identify(header, line, row), repeat: Number(repeat[1]), steps: nested });
      } else if (/^if\s+/i.test(header)) {
        const predicate = header.slice(2).trim();
        if (mode === 'runtime') {
          if (!predicate || predicate.length > 2000 || predicate.includes('${')) fail(line, 'Use a static runtime question up to 2000 characters.');
          if (literalCredential(predicate)) fail(line, 'Remove literal credentials from the runtime question.');
        } else {
          try {
            condition(predicate);
          } catch {
            fail(line, 'Use a native boolean expression after If.');
          }
        }
        body.push({ id: identify(header, line, row), if: mode === 'runtime' ? { ai: predicate } : predicate, then: nested });
      } else fail(line, 'Expected Repeat N times, If, Otherwise or Else.');
      frames.push({ body: nested, line });
      if (child && row) fail(line, 'Expand inline editor blocks into individual rows.');
      if (child) append(child, depth + 1, line);
      return;
    }
    const id = identify(instruction, line, row);
    if (/^use(?:\s|$)/i.test(instruction)) {
      let call;
      try {
        call = readUse(instruction, true);
      } catch {
        fail(line, 'Check the flow name and arguments.');
      }
      if (!call) fail(line, 'Expected a flow name.');
      // The draft keeps flow calls verbatim, so reject literal credentials before writing it.
      // Arguments are data: the instruction sentence forms do not apply to them.
      if (/[=:]/.test(String(call.use))) fail(line, 'Write flow arguments after with, as NAME=secret:KEY.');
      // Literal mode keeps JSON escapes, so \" must not hide a quoted key from the check.
      for (const [name, raw] of Object.entries((call.with ?? {}) as Record<string, unknown>)) {
        const value = String(raw).replace(/\\(["'])/g, '$1');
        if (unsafeInput(name, value) || literalCredential(name + ' ' + value))
          fail(line, 'Pass sensitive flow arguments as secret:NAME.');
      }
      if (row?.pin) fail(line, 'A flow cannot have a click pin.');
      body.push({ id, ...metadata, ...call, ...(mode ? { mode: mode === 'onrun' ? 'compile-on-run' : mode } : {}) });
      return;
    }
    if (mode === 'onrun') fail(line, '@onrun applies to a Use line only.');
    assertSafePrompt(instruction, 'AI instructions line ' + line);
    const ai: Step = { instruction };
    if (mode) ai.mode = mode;
    if (mode === 'runtime') {
      if (instruction.length > 2000) fail(line, 'Shorten the runtime instruction.');
      if (/^(assert|check|verify)\s/i.test(instruction)) ai.action = 'assert';
      else if (/^(click|select|tap|scroll)\s/i.test(instruction)) ai.action = 'act';
      else fail(line, 'Use an explicit runtime assertion or action. Author type and read in YAML.');
    }
    if (row?.pin) {
      if (!/^click\s/i.test(instruction)) fail(line, 'A locator pin needs an explicit Click instruction.');
      ai.action = 'act';
      ai.compiled = [{ click: { locators: row.pin } }];
    }
    body.push({ id, ...metadata, ai });
  }
  function identify(text: string, line: number, row?: AIEditorLine) {
    if (row) {
      const id = row.lineId;
      lines.push({ line, id });
      return id;
    }
    const hash = createHash('sha256').update(text).digest('hex').slice(0, 20);
    const occurrence = (occurrences.get(hash) ?? 0) + 1;
    occurrences.set(hash, occurrence);
    const id = 'ai-' + hash + '-' + occurrence;
    lines.push({ line, id });
    return id;
  }
  const queued: (Source | { heading: string; line: number })[] = [];
  function script(header: Source, body: Source[]) {
    const { depth, line, row } = header;
    if (depth > MAX_BLOCK_DEPTH || !frames[depth]) fail(line, 'Indent only under a block, at most four levels.');
    if (!body.length) fail(line, 'Expected an indented body.');
    for (const child of [header, ...body])
      if (child.row?.pin || (child.row?.executionMode ?? 'auto') !== 'auto' || child.text.startsWith('@'))
        fail(child.line, 'A JavaScript block takes plain instructions without pins or modes.');
    const text = ['JavaScript block:', header.text, ...body.map((l) => '  '.repeat(l.depth - depth) + l.text)].join('\n');
    const guidance = [header, ...body].flatMap((l) => l.row?.guidance ?? []);
    for (const entry of guidance) assertSafePrompt(entry, 'AI instructions line ' + line);
    if (text.length > 8192 || lines.length >= 10000) fail(line, 'Split long instructions into smaller projects.');
    assertSafePrompt(text, 'AI instructions line ' + line);
    const id = identify(text, line, row);
    for (const child of body) lines.push({ line: child.line, id });
    frames[depth].body.push({
      id,
      ...(guidance.length ? { directives: guidance } : {}),
      ai: { instruction: text, action: ['scriptEval'] },
    });
  }
  function emit() {
    for (let i = 0; i < queued.length; i++) {
      const item = queued[i];
      if ('heading' in item) {
        heading(item.heading, item.line);
        continue;
      }
      close(item.depth);
      const after = queued[i + 1];
      const opensBlock =
        item.text.endsWith(':') && !nativeHeader.test(item.text) && !!after && !('heading' in after) && after.depth > item.depth;
      if (!scriptHeader.test(item.text) && !opensBlock) {
        append(item.text, item.depth, item.line, item.row);
        continue;
      }
      const body: Source[] = [];
      for (let next = queued[i + 1]; next && !('heading' in next) && next.depth > item.depth; next = queued[++i + 1])
        body.push(next);
      script(item, body);
    }
  }
  function heading(transaction: string, line: number) {
    close(0);
    if (frames[0].body !== steps && !frames[0].body.length) fail(frames[0].line, 'Empty transaction.');
    if (!transaction) fail(line, 'Expected a transaction name.');
    const body: Step[] = [];
    steps.push({ transaction, steps: body });
    frames[0] = { body, line };
  }
  if (typeof input !== 'string') {
    const seen = new Set<string>();
    let transaction: string | undefined;
    let bytes = 0;
    for (const [index, candidate] of input.entries()) {
      const line = index + 1;
      const parsed = editorLine.safeParse(candidate);
      if (!parsed.success)
        fail(line, 'Unsupported editor row. Check metadata, pins, skips and saved answers.');
      const row = parsed.data;
      if (row.scenarioId !== input[0].scenarioId) fail(line, 'Import one scenario at a time.');
      if (seen.has(row.lineId)) fail(line, 'Duplicate editor line ID.');
      seen.add(row.lineId);
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (bytes > limit) fail(line, 'Split the editor draft into smaller projects.');
      if (transaction !== (row.transaction ?? 'Main')) {
        transaction = row.transaction ?? 'Main';
        queued.push({ heading: transaction, line });
      }
      queued.push({ text: row.text, depth: row.depth ?? 0, line, row });
    }
  } else
    for (const [index, source] of input.split(/\r?\n/).entries()) {
      const line = index + 1;
      if (!source.trim()) continue;
      if (source.length > 8192) fail(line, 'Shorten the source line.');
      if (source.trimStart().startsWith('#')) {
        queued.push({ heading: source.trim().replace(/^#+\s*/, ''), line });
        continue;
      }
      const unnumbered = source.replace(NUMBER_PREFIX_RE, '$1');
      const spaces = unnumbered.match(/^[ \t]*/)![0].replaceAll('\t', '  ').length;
      if (spaces % 2 || !unnumbered.trim())
        fail(line, 'Use two spaces per level and a nonempty instruction.');
      queued.push({ text: unnumbered.trim(), depth: spaces / 2, line });
    }
  emit();
  close(-1);
  return {
    yaml: stringify({ version: 1, scenarios: { main: { steps } } }, { lineWidth: 0 }),
    lines,
    separators,
  };
}

const help = 'miniperf project import-ai FILE --output NEW.yaml [--json]';
export async function importAICommand(args: string[]) {
  const { positionals, values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      output: { type: 'string', short: 'o' },
      json: { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  if (values.help) {
    console.log(help + '\nUse "@runtime If the cookie banner is visible:" for a live question. Indent its actions and align "Otherwise:" with the header. Plain If takes a native expression.');
    return 0;
  }
  if (positionals.length !== 1 || !values.output || !/(?<!\.lock)\.ya?ml$/i.test(values.output))
    throw Error(help);
  const input = await open(positionals[0], constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
  let raw: string;
  try {
    const stat = await input.stat();
    if (!stat.isFile() || stat.size > limit) throw Error('Use a regular UTF-8 file up to 1 MiB.');
    const data = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await input.read(data, offset, data.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== stat.size) throw Error('Input changed while reading. Review the file and retry.');
    raw = new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(0, offset));
  } finally {
    await input.close();
  }
  const { yaml, lines } = importAIInstructions(raw);
  await publish(values.output, yaml);
  console.log(
    values.json
      ? JSON.stringify({ lines })
      : 'Created a draft. Review the YAML and run miniperf plan before compiling.',
  );
  return 0;
}
