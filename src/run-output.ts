import {appendFile} from 'node:fs/promises';
import type { ResultSource } from './result-watermarks.js';
import { reconcileUntimed, type UntimedKpiRow } from './untimed.js';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { ResultAggregator, type SampleObservation, type HistoricalObservation } from './results.js';
import { LdjsonWriter, redactResultText } from './ldjson.js';
import { createEvidenceStore, redactEvidenceText, type EvidenceSample } from './evidence.js';
import { countsUnmeasuredReplayConnect } from './executors/replay.js';
import type { RunCriteria } from './run-criteria.js';
import { replayRows } from './replay-rows.js';
import { inferVersion, validate } from './schemas/index.js';
import { isObject } from './plan.js';
import { platformResults, redact } from './result-profile.js';
import { completeSample, type Gauges } from './kpi-complete.js';

function shareableObservation<T extends SampleObservation | HistoricalObservation>(sample: T): T {
  // A plugin can leave these out. The redaction below needs text.
  for (const value of [sample.scenarioId, sample.executor, sample.label] as unknown[])
    if (typeof value !== 'string' || !value) throw new TypeError('scenarioId, executor and label are required');
  if (typeof sample.scenarioId === 'string' && redactEvidenceText(sample.scenarioId) !== sample.scenarioId) {
    throw new Error('Sensitive data in result scenario identity');
  }
  return {
    ...sample, scenarioRef: redactEvidenceText(sample.scenarioRef ?? sample.scenarioId),
    label: redactEvidenceText(redact(sample.label)),
    ...(sample.stepLabel !== undefined && {stepLabel:redactEvidenceText(redact(sample.stepLabel))}),
    ...(typeof sample.responseCode === 'string' && {responseCode:redactResultText(sample.responseCode)}),
    ...(sample.error && {error:{code:redactEvidenceText(redact(sample.error.code)),message:redactEvidenceText(redact(sample.error.message))}}),
  };
}

export function captureEnabled(settings: Record<string, unknown>): boolean {
  if (settings.captureErrorBodies !== undefined) {
    if (typeof settings.captureErrorBodies !== 'boolean') throw new TypeError('settings.captureErrorBodies must be a YAML boolean (true or false)');
    return settings.captureErrorBodies;
  }
  const env = isObject(settings.env) ? settings.env : {};
  const configured = env.MAXOPERF_RUNNER_ERROR_BODY_CAPTURE;
  return configured === undefined || String(configured) === '1';
}

export async function createRunOutput(directory: string, settings: Record<string, unknown>, criteria?: RunCriteria, runnerId:string=randomUUID(), replay=false, managed=false, sources?: readonly ResultSource[], platform: boolean = platformResults()) {
  const gauges: Gauges = new Map();
  const evidenceEnabled = captureEnabled(settings);
  const aggregate = new ResultAggregator(runnerId);
  // Offline inputs can start out of order. Hold interval exports before even
  // the first sample, while leaving observation-only live tails streaming.
  aggregate.replayPending = sources?.some(source =>
    source.executor === 'external-results-loader' && source.policy !== 'reader') ?? replay;
  const writer = await LdjsonWriter.create({directory, runnerId, sources, allowUntimed:!managed, kpiFormat:managed ? 'managed-v1' : 'saved', flushIntervalMs:replay ? 0 : undefined, onClosedSecond:criteria?.reports().length ? second => criteria.closeSecond(second) : undefined});
  const evidencePath = join(directory, `maxoperf-error-bodies.${randomUUID()}.json`);
  const evidence = createEvidenceStore({path:evidencePath, runnerId, enabled:evidenceEnabled, publishIntervalMs:10000});
  let done: Promise<void> | undefined;
  const {captureRow,captureUntimed,replayKpis,replayErrors,replayUntimed} =
    replayRows(managed, (second,executor,scenario) => writer.holdReplaySecond(second,executor,scenario));
  return {
    aggregate, evidence, evidencePath, writer,
    async accept(event: SampleEvent) {
      if (platform && (event.kind === 'observation' || event.kind === 'replay-unclassified') && event.executor !== 'external-results-loader') event = completeSample(event, gauges);
      if (event.kind === 'observation') {
        // ResultAggregator verifies the observation at the SDK boundary.
        const observation = event as unknown as SampleObservation;
        const normalized = shareableObservation(observation);
        normalized.timestampMs = await writer.add(normalized);
        aggregate.add(normalized);
        criteria?.add(normalized, countsUnmeasuredReplayConnect(event));
        // Response times exclude browser start, AI inference and AI tool time. Keep the wall time beside them.
        if (normalized.wallMs !== undefined) {
          const {timestampMs,scenarioRef,label,stepLabel,sampleKind,elapsedMs,wallMs} = normalized;
          await appendFile(join(directory,'wall-times.ldjson'),redactResultText(JSON.stringify(
            {timestampMs,scenarioRef,label,stepLabel,sampleKind,elapsedMs,wallMs}))+'\n',{mode:0o600});
        }
      } else if (event.kind === 'replay-unclassified') {
        const sample=event as unknown as HistoricalObservation;
        const observed=shareableObservation({...sample,outcome:'unclassified' as const});
        observed.timestampMs = await writer.add(observed); aggregate.addHistorical(observed); criteria?.add(observed, countsUnmeasuredReplayConnect(event));
      } else if (event.kind === 'replay-untimed') {
        aggregate.replayPending = true;
        if (managed) throw new Error('Managed v1 output does not support untimed observations');
        const problems = validate('scenario-kpi-untimed',inferVersion('scenario-kpi-untimed',event.row),event.row);
        if (problems.length) throw new Error(`Invalid untimed replay: ${problems.join('; ')}`);
        captureUntimed(event.row as UntimedKpiRow);
      } else if (event.kind === 'replay-aggregate' || event.kind === 'replay-error') {
        aggregate.replayPending = true;
        captureRow(event.row,event.kind==='replay-aggregate'?'kpi':'error');
      } else if (event.kind === 'engine-metric') {
        await appendFile(join(directory,'engine-metrics.ldjson'),redact(JSON.stringify(event.row))+'\n',{mode:0o600});
      } else if (event.kind === 'failed-exchange') {
        if (!isObject(event.evidence)) throw new Error('Failed exchange event requires evidence');
        evidence.record(event.evidence as unknown as EvidenceSample);
      }
    },
    finish(): Promise<void> {
      done ??= (async () => {
        try {
          const rows=[...replayKpis.values()], errors=[...replayErrors.values()];
          const sideRows = [...replayUntimed.values()];
          if (rows.length || errors.length || sideRows.length) {
            const timed = reconcileUntimed(rows,sideRows);
            aggregate.addHistoricalRows(timed,errors);
            aggregate.addUntimedRows(sideRows);
            criteria?.addHistoricalRows(timed,errors,sideRows);
            await writer.addReplayRows(rows as unknown as Record<string,unknown>[],errors,sideRows);
            replayKpis.clear();
            replayErrors.clear();
            replayUntimed.clear();
          }
        } finally { try { await writer.finalize(); } finally { await evidence.finish(); } }
        aggregate.replayPending = false;
      })();
      return done;
    },
  };
}
