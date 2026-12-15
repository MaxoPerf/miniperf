import type { GatlingGroups } from './classic/gatling-groups.js';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { redactEvidenceText } from '../evidence.js';
import { redactResultText } from '../ldjson.js';
import { parseGatlingBinary } from './classic/gatling-log.js';
import { koFailure } from './classic/gatling-generated.js';

function safeText(value: string): string {
  return redactResultText(redactEvidenceText(value)).replace(/[\x00-\x1f\x7f-\x9f]/g, ' ');
}

/**
 * Read one finished Gatling 3.13 or 3.14 simulation.log. The live decoder validates
 * the complete bounded file before any observation reaches aggregation.
 * Binary records carry only the KO message, so classify it like a native run.
 */
export function* importGatling(data: Buffer, scenarioId: string, scenarioRef?: string, mode: GatlingGroups = 'requests'): Iterable<SampleEvent> {
  const rows = parseGatlingBinary(data, mode);
  if (!rows.length) throw new Error('Gatling log contains no request measurements');
  for (const row of rows) {
    // The run timestamp and signed request offset are separate wire fields.
    if (!Number.isSafeInteger(row.timestampMs)) throw new Error('Invalid Gatling request time');
  }
  for (const row of rows) {
    const base = {
      timestamp: row.timestampMs, timestampMs: row.timestampMs,
      scenarioId, ...(scenarioRef !== undefined && { scenarioRef }),
      executor: 'gatling', sampleKind: mode === 'transactions' ? 'transaction' : 'request', label: safeText(row.label),
      groups: row.groups.map(safeText), elapsedMs: row.elapsedMs, evidenceAvailability: 'unavailable',
    };
    if (row.passed) yield { ...base, kind: 'observation', outcome: 'passed' };
    else yield {
      // Classify the native text, then redact what is kept.
      ...base, kind: 'observation', failureObserved: true, outcome: koFailure(row.message).outcome,
      error: { code: '', message: safeText(row.message) },
    };
  }
}
