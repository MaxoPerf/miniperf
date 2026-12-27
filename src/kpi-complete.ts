import type { SampleEvent } from '@maxoperf/miniperf-sdk';

export type Gauges = Map<string, { since: number; gauge?: { concurrency: number; partitionId?: string } }>;
/** Executors that measure the field themselves. A passed, answered sample from one of them keeps a missing field missing. */
export const measuredFields = {
  bytes: ['apiritif', 'jmeter', 'locust', 'siege', 'tsung', 'k6'],
  latencyMs: ['apiritif', 'jmeter', 'k6'],
  connectMs: ['jmeter', 'k6'],
} as const;
export const settleMs = 10_000;

/** Fill every field of a sample for a host that needs complete rows. */
export function completeSample(event: SampleEvent, gauges: Gauges): SampleEvent {
  const key = JSON.stringify([event.executor, event.scenarioId]);
  const known = gauges.get(key) ?? { since: event.timestamp };
  const concurrency = event.concurrency as number | undefined, partitionId = event.partitionId as string | undefined;
  if (concurrency !== undefined && concurrency > 0) known.gauge = { concurrency, partitionId };
  gauges.set(key, known);
  const unclassified = event.kind === 'replay-unclassified', failureObserved = event.failureObserved === true;
  const { outcomeAvailability: _a, failureObserved: _f, ...rest } = event as SampleEvent & { outcomeAvailability?: unknown; failureObserved?: unknown };
  const sample: Record<string, unknown> = { ...rest };
  if (unclassified) {
    sample.kind = 'observation';
    sample.outcome = failureObserved ? 'failed_assertion' : 'passed';
    if (failureObserved) sample.error = sample.error ?? { code: String(event.responseCode ?? ''), message: 'unknown error' };
  }
  const answered = /^[1-5]\d\d$/.test(String(event.responseCode ?? '')) && event.outcome === 'passed';
  for (const field of ['bytes', 'latencyMs', 'connectMs'] as const)
    sample[field] = event[field] !== undefined ? event[field]
      : answered && (measuredFields[field] as readonly string[]).includes(String(event.executor)) ? undefined : 0;
  const gauge = known.gauge ?? { concurrency: event.timestamp - known.since < settleMs ? 1 : undefined, partitionId: partitionId ?? 'users' };
  Object.assign(sample, gauge);
  if (String(sample.outcome).startsWith('failed') && (sample.sampleKind ?? 'transaction') === 'transaction')
    sample.error = sample.error ?? { code: '', message: 'The tool reported a failed request without details' };
  const error = sample.error as { code: string; message: string } | undefined;
  if (error?.message) sample.error = { ...error, message: error.message.replace(/\u001b\[[0-9;]*m/g, '') };
  return sample as SampleEvent;
}
