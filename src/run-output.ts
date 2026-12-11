import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { ResultAggregator, type SampleObservation, type HistoricalObservation } from './results.js';
import { LdjsonWriter } from './ldjson.js';
import { createEvidenceStore, type EvidenceSample } from './evidence.js';
import type { RunCriteria } from './run-criteria.js';
import { isObject } from './plan.js';

export function captureEnabled(settings: Record<string, unknown>): boolean {
  if (typeof settings.captureErrorBodies === 'boolean') return settings.captureErrorBodies;
  const env = isObject(settings.env) ? settings.env : {};
  const configured = env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE;
  return configured === undefined || String(configured) === '1';
}

export async function createRunOutput(directory: string, settings: Record<string, unknown>, criteria?: RunCriteria, runnerId:string=randomUUID(), replay=false) {
  const aggregate = new ResultAggregator();
  const writer = await LdjsonWriter.create({directory, flushIntervalMs:replay ? 0 : undefined, onClosedSecond:second => criteria?.closeSecond(second)});
  const evidencePath = join(directory, `maxoperf-error-bodies.${randomUUID()}.json`);
  const evidence = createEvidenceStore({path:evidencePath, runnerId, enabled:captureEnabled(settings)});
  let done: Promise<void> | undefined;
  return {
    aggregate, evidence, evidencePath, writer,
    async accept(event: SampleEvent) {
      if (event.kind === 'observation') {
        // ResultAggregator verifies the observation at the SDK boundary.
        const observation = event as unknown as SampleObservation;
        const normalized = {...observation, scenarioRef: observation.scenarioRef ?? observation.scenarioId};
        aggregate.add(normalized);
        criteria?.add(normalized);
        await writer.add(normalized);
      } else if (event.kind === 'replay-unclassified') {
        const sample=event as unknown as HistoricalObservation;
        const observed: HistoricalObservation={...sample, scenarioRef:sample.scenarioRef ?? sample.scenarioId, outcome:'unclassified'};
        aggregate.addHistorical(observed); criteria?.add(observed); await writer.add(observed);
      } else if (event.kind === 'failed-exchange') {
        if (!isObject(event.evidence)) throw new Error('Failed exchange event requires evidence');
        evidence.record(event.evidence as unknown as EvidenceSample);
      }
    },
    finish(): Promise<void> {
      done ??= (async () => {
        try { await writer.finalize(); }
        finally { evidence.flush(); }
      })();
      return done;
    },
  };
}
