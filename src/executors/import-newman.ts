import { stripVTControlCharacters } from 'node:util';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { z } from 'zod';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { caseEvents, readNewmanCase } from './functional/readers.js';

// Keep only the reporter fields the live case reader consumes. Collections
// include executable scripts, resolved URLs, headers, variables and bodies.
const count = z.int().nonnegative();
const key = z.string().min(1).max(8192);
const cursor = z.object({ httpRequestId: key.optional(), ref: key.optional() });
const error = z.object({
  name: key.optional(),
  message: z.string().max(65536).optional(),
  stack: z.string().max(65536).optional(),
});
const scripts = z.array(z.object({ error })).optional();
const execution = z.object({
  item: z.object({ name: key }),
  cursor: cursor.optional(),
  miniperfRequest: z.object({ id: key, timestamp: count }).optional(),
  response: z
    .object({
      code: z.int().min(100).max(599),
      responseTime: z.number().nonnegative().nullish(),
      responseSize: count.nullish(),
    })
    .nullish(),
  requestError: error.nullish(),
  error: error.nullish(),
  assertions: z
    .array(z.object({ assertion: z.string(), skipped: z.boolean().optional(), error: error.optional() }))
    .optional(),
  prerequestScript: scripts,
  testScript: scripts,
});
const totals = z.object({ total: count, failed: count, pending: z.literal(0).optional() });
const report = z.object({
  run: z.object({
    error: z.null(),
    timings: z.object({ started: count, completed: count }),
    stats: z.object({ requests: totals.optional(), assertions: totals.optional() }).optional(),
    executions: z.array(execution).min(1),
    failures: z.array(z.object({ cursor, error })),
  }),
});

function safe(text: string) {
  return redactResultText(redactEvidenceText(stripVTControlCharacters(text))).replace(
    /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g,
    ' ',
  );
}

function decode(data: Buffer) {
  const { run } = report.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data)));
  const { started, completed } = run.timings;
  if (completed < started) throw Error();
  const byRequest = new Map<string, number>(),
    byRef = new Map<string, number>();
  let assertions = 0,
    failedAssertions = 0,
    requestErrors = 0;
  const cases = run.executions.map((item, index) => {
    const { httpRequestId, ref } = item.cursor ?? {};
    if (httpRequestId) {
      if (byRequest.has(httpRequestId)) throw Error();
      byRequest.set(httpRequestId, index);
    }
    if (ref) {
      if (byRef.has(ref)) throw Error();
      byRef.set(ref, index);
    }
    const receipt = item.miniperfRequest;
    if (receipt && (receipt.id !== httpRequestId || receipt.timestamp < started || receipt.timestamp > completed))
      throw Error();
    if (!item.response && !item.requestError && !item.error) throw Error();
    if (item.requestError) requestErrors++;
    assertions += item.assertions?.length ?? 0;
    const failed = item.assertions?.filter((entry) => entry.error).length ?? 0;
    failedAssertions += failed;

    // The stock JSON reporter has a run epoch and individual durations only.
    // The MiniPerf receipt identifies the request callback, not a start time.
    const sample = readNewmanCase(item, started);
    sample.label = safe(sample.label);
    if (!sample.label.trim()) throw Error();
    if (sample.message !== undefined) sample.message = safe(sample.message);
    if (sample.stacktrace !== undefined) sample.stacktrace = safe(sample.stacktrace);
    if (item.response?.responseSize != null) sample.bytes = item.response.responseSize;
    return {
      sample,
      timestampSource: receipt ? 'request' : 'run',
      failures:
        failed +
        Number(!!item.requestError) +
        Number(!!item.error) +
        (item.prerequestScript?.length ?? 0) +
        (item.testScript?.length ?? 0),
    };
  });

  // A failure appears both on an execution and in the run summary. Reconcile
  // it once. Pre-request script errors have a cursor ref before a request ID.
  for (const {
    cursor: { httpRequestId, ref },
  } of run.failures) {
    const index = httpRequestId ? byRequest.get(httpRequestId) : ref ? byRef.get(ref) : undefined;
    if (index === undefined || (ref && byRef.get(ref) !== index) || --cases[index].failures < 0) throw Error();
  }
  const requests = run.stats?.requests,
    checks = run.stats?.assertions;
  if (
    cases.some((item) => item.failures !== 0) ||
    (requests && (requests.total !== cases.length || requests.failed !== requestErrors)) ||
    (checks && (checks.total !== assertions || checks.failed !== failedAssertions))
  )
    throw Error();
  return cases;
}

export function* importNewman(data: Buffer, id: string, ref?: string): Iterable<SampleEvent> {
  if (data.length > 16 * 1024 * 1024) throw Error('Newman JSON report exceeds 16 MiB');
  let cases;
  try {
    cases = decode(data);
  } catch {
    throw Error('Invalid or incomplete Newman JSON report');
  }
  const identity = { scenarioId: id, ...(ref !== undefined && { scenarioRef: ref }), executor: 'newman' };
  for (const { sample, timestampSource } of cases)
    for (const event of caseEvents([sample], identity))
      yield { ...event, timestampSource, evidenceAvailability: 'unavailable' };
}
