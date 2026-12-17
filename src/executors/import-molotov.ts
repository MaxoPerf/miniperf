import { MolotovGauge } from './load/molotov.js';
import { isUtf8 } from 'node:buffer';
import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { z } from 'zod';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';

// MiniPerf's Molotov event hook writes one JSON line per completed scenario
// and per HTTP response. The two tiers have independent start times.
const timing = {
  label: z.string().trim().min(1).max(8192),
  timestampMs: z.int().nonnegative().max(8_640_000_000_000_000),
  elapsedMs: z.number().nonnegative().max(2_147_483_647),
  message: z.string().max(65536),
};
const url = z
  .string()
  .max(8192)
  .refine((s) => /^https?:\/\/[^/\\?#]/i.test(s) && !/[\s\\]/.test(s) && URL.canParse(s));
const workerId = z.string().regex(/^[1-9]\d{0,9}$/);
const record = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('workers'), workers: z.int().nonnegative() }),
  z.strictObject({
    ...timing,
    workerId,
    kind: z.literal('request'),
    label: url,
    outcome: z.enum(['passed', 'failed_error_code']),
    code: z.string().regex(/^[1-5]\d\d$/),
  }),
  z.strictObject({
    ...timing,
    workerId,
    kind: z.literal('transaction'),
    outcome: z.enum(['passed', 'failed_assertion', 'failed_error_code']),
    code: z.string().regex(/^(?:[A-Za-z_]\w{0,127})?$/),
  }),
  // Supplemental response captures have no observation of their own. Never
  // decode or publish their private headers, bodies or attachment details.
  z.object({
    ...timing,
    kind: z.literal('exchange'),
    code: z.string().regex(/^[45]\d\d$/),
    method: z.string().min(1),
    label: url,
    url,
    status: z.int().min(400).max(599),
  }),
]);

function safe(value: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(value))).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

function parse(text: string, line: number) {
  try {
    let count = 0;
    const value = JSON.parse(text, (_, item) => {
      if (item && typeof item === 'object' && !Array.isArray(item)) count += Object.keys(item).length;
      return item;
    });
    // Count keys before and after parsing so an escaped duplicate cannot
    // replace a status, timestamp or outcome.
    for (const token of text.matchAll(/"(?:[^"\\]|\\.)*"(\s*:)?/g)) if (token[1]) count--;
    if (count === 0) {
      const row = record.parse(value);
      if (row.kind === 'workers') return row;
      if (row.kind === 'exchange') {
        if (row.url === row.label && row.status === Number(row.code)) return row;
      } else if (row.kind === 'request') {
        if ((row.outcome === 'passed') === Number(row.code) < 400) return row;
      } else if (row.outcome === 'passed') {
        if (!row.code && !row.message) return row;
      } else if (row.code && (row.code !== 'AssertionError' || row.outcome === 'failed_assertion')) {
        // AssertionError subclasses retain the Python class name in code.
        return row;
      }
    }
  } catch {
    // Parser and schema exceptions may contain arbitrary recorded secrets.
  }
  throw Error('Invalid Molotov record on line ' + line);
}

export function* importMolotov(data: Buffer, scenarioId: string, scenarioRef?: string): Iterable<SampleEvent> {
  let observed = false;
  for (const event of molotovSamples(data, scenarioId, scenarioRef, { gauge: new MolotovGauge(), line: 0 })) {
    observed = true;
    yield event;
  }
  if (!observed) throw Error('No Molotov observations');
}

/** Whole lines of a Molotov file. The worker gauge and line number carry over between blocks. */
export function* molotovSamples(
  data: Buffer,
  scenarioId: string,
  scenarioRef: string | undefined,
  state: { gauge: MolotovGauge; line: number },
): Iterable<SampleEvent> {
  const { gauge } = state;
  for (let start = 0; start < data.length; ) {
    const lf = data.indexOf(10, start);
    const end = lf < 0 ? data.length : lf;
    const bytes = data.subarray(start, end);
    start = end + 1;
    const line = ++state.line;
    if (bytes.length > 8 * 1024 * 1024) throw Error('Molotov record exceeds 8 MiB');
    if (!isUtf8(bytes)) throw Error('Invalid Molotov encoding on line ' + line);
    const text = bytes.toString();
    if (!text.trim()) continue;
    const row = parse(text, line);
    if (row.kind === 'workers') {
      gauge.update(row.workers);
      continue;
    }
    if (row.kind === 'exchange') continue;
    const label = safe(row.label);
    if (!label.trim()) throw Error('Invalid Molotov label on line ' + line);
    yield {
      kind: 'observation',
      timestamp: row.timestampMs,
      timestampMs: row.timestampMs,
      scenarioId,
      ...(scenarioRef !== undefined && { scenarioRef }),
      executor: 'molotov',
      workerId: row.workerId,
      sampleKind: row.kind,
      label,
      elapsedMs: row.elapsedMs,
      outcome: row.outcome,
      evidenceAvailability: 'unavailable',
      ...gauge.metrics(row.kind, row.code),
      ...(row.outcome !== 'passed' && { error: { code: row.code, message: safe(row.message) } }),
    };
  }
}
