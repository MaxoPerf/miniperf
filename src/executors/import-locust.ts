import { randomUUID } from 'node:crypto';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { z } from 'zod';
import { redactResultText } from '../ldjson.js';
import { redactEvidenceText } from '../evidence.js';

// MiniPerf's local Locust request listener writes samples.jsonl. Worker reports
// and Locust's summary exports lack individual request times.
const identity = {
  label: z.string().min(1).max(8192),
  timestampMs: z.int().nonnegative(),
  elapsedMs: z.number().nonnegative(),
};
const metric = z.int().nonnegative().nullish();
const request = z.object({
  kind: z.literal('request'),
  ...identity,
  outcome: z.enum(['passed', 'failed_assertion', 'failed_error_code']),
  code: z.string().regex(/^(?:[1-5]\d\d|0)?$/),
  message: z.string().max(65536),
  size: metric,
  users: metric,
  status: z.union([z.literal(0), z.int().min(100).max(599)]).nullish(),
});
// A captured exchange supplements the failed request. Never replay its body,
// headers or URL, or count it as a second observation.
const exchange = z.object({
  kind: z.literal('exchange'),
  ...identity,
  method: z.string().min(1),
  url: z.string().min(1),
});
const record = z.discriminatedUnion('kind', [request, exchange]);

function safeText(value: string) {
  return redactResultText(redactEvidenceText(value)).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

export function* importLocust(data: Buffer, scenarioId: string, scenarioRef?: string): Iterable<SampleEvent> {
  let observed = false;
  for (const event of locustEvents(data, scenarioId, scenarioRef, randomUUID())) {
    observed = true;
    yield event;
  }
  if (!observed) throw Error('No Locust request observations');
}

/** Decode one run of complete lines. A block of a larger report may hold only exchange records. */
export function* locustEvents(data: Buffer, scenarioId: string, scenarioRef: string | undefined,
    partitionId: string, line = 0): Iterable<SampleEvent> {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (let start = 0; start < data.length; ) {
    const lf = data.indexOf(10, start);
    const end = lf < 0 ? data.length : lf;
    const bytes = data.subarray(start, end);
    start = end + 1;
    line++;
    if (bytes.length > 8 * 1024 * 1024) throw Error('Locust record exceeds 8 MiB');
    let value: unknown;
    try {
      const text = decoder.decode(bytes);
      if (!text.trim()) continue;
      value = JSON.parse(text);
    } catch {
      throw Error('Invalid Locust JSON on line ' + line);
    }
    const parsed = record.safeParse(value);
    if (!parsed.success) throw Error('Invalid Locust request record on line ' + line);
    const row = parsed.data;
    if (row.kind === 'exchange') continue;
    yield {
      kind: 'observation',
      timestamp: row.timestampMs,
      timestampMs: row.timestampMs,
      scenarioId,
      ...(scenarioRef !== undefined && { scenarioRef }),
      executor: 'locust',
      label: safeText(row.label),
      sampleKind: 'request',
      outcome: row.outcome,
      elapsedMs: row.elapsedMs,
      evidenceAvailability: 'unavailable',
      ...(row.size != null && { bytes: row.size }),
      ...(row.users != null && { concurrency: row.users, partitionId }),
      ...(row.status && { responseCode: String(row.status) }),
      ...(row.outcome !== 'passed' && { error: { code: row.code, message: safeText(row.message) } }),
    };
  }
}
