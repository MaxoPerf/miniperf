import type { ResultSource } from './result-watermarks.js';
import { isUntimedMarker, populationKey, reconcileUntimed, type UntimedKpiRow, type UntimedMarker } from './untimed.js';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SampleEvent } from '@maxoperf/miniperf-sdk';
import { ResultAggregator, type SampleObservation, type HistoricalObservation, type HistoricalErrorRow } from './results.js';
import { LdjsonWriter, redactResultCodes, redactResultText } from './ldjson.js';
import { createEvidenceStore, redactEvidenceText, type EvidenceSample } from './evidence.js';
import { countsUnmeasuredReplayConnect } from './executors/replay.js';
import type { RunCriteria } from './run-criteria.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { inferVersion, validate } from './schemas/index.js';
import { isObject } from './plan.js';

function shareableObservation<T extends SampleObservation | HistoricalObservation>(sample: T): T {
  if (typeof sample.scenarioId === 'string' && redactEvidenceText(sample.scenarioId) !== sample.scenarioId) {
    throw new Error('Sensitive data in result scenario identity');
  }
  return {
    ...sample, scenarioRef: redactEvidenceText(sample.scenarioRef ?? sample.scenarioId),
    label: redactEvidenceText(sample.label),
    ...(sample.stepLabel !== undefined && {stepLabel:redactEvidenceText(sample.stepLabel)}),
    ...(typeof sample.responseCode === 'string' && {responseCode:redactResultText(sample.responseCode)}),
    ...(sample.error && {error:{code:redactEvidenceText(sample.error.code),message:redactEvidenceText(sample.error.message)}}),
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

export async function createRunOutput(directory: string, settings: Record<string, unknown>, criteria?: RunCriteria, runnerId:string=randomUUID(), replay=false, managed=false, sources?: readonly ResultSource[]) {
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
  const replayKpis=new Map<string,HistoricalKpiRow | UntimedMarker>(), replayErrors=new Map<string,HistoricalErrorRow & Record<string,unknown>>();let replayBytes=0;
  const replayUntimed = new Map<string,UntimedKpiRow>();
  function reserveReplay(row:unknown) {const bytes=Buffer.byteLength(JSON.stringify(row));if(replayKpis.size+replayErrors.size+replayUntimed.size>=100000 || replayBytes+bytes>64*1024*1024)throw new Error('Replay row capacity exceeded');replayBytes+=bytes;}
  function canonical(value:unknown):string {if(Array.isArray(value))return `[${value.map(canonical).join(',')}]`;if(isObject(value))return `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;return JSON.stringify(value)??'null';}
  function captureRow(value:unknown,kind:'kpi'|'error') {
    if(!isObject(value))throw new Error('Invalid replay row');const id=kind==='kpi'?'scenario-kpi':'scenario-error';const problems=validate(id,inferVersion(id,value),value);if(problems.length)throw new Error(`Invalid replay row: ${problems.join('; ')}`);
    const timestamp=typeof value.timestamp==='number'?value.timestamp:Date.parse(String(value.timestamp))/1000;if(!Number.isSafeInteger(timestamp)||timestamp<0)throw new Error('Replay timestamp must be whole epoch seconds');
    const row={...value,timestamp};if(kind==='kpi'){
      if (managed && isUntimedMarker(row)) throw new Error('Managed v1 output does not support untimed observations');
      const typed=redactResultCodes(row) as unknown as HistoricalKpiRow;const key=JSON.stringify([typed.runner_id??null,typed.timestamp,typed.scenario_id,typed.scenario_ref??null,typed.executor,typed.label,typed.sample_kind??'transaction',typed.step_label??'',typed.outcome??'all']);const old=replayKpis.get(key);if(old&&canonical(old)!==canonical(typed))throw new Error('Conflicting replay KPI rows');if(!old){reserveReplay(typed);writer.holdReplaySecond(timestamp,typed.executor,typed.scenario_id);replayKpis.set(key,typed);}
    } else {
      const typed=row as unknown as HistoricalErrorRow & Record<string,unknown>;
      if(typeof typed.scenario_id!=='string'||typeof typed.executor!=='string'||typeof typed.label!=='string'||typeof typed.responseCode!=='string'||typeof typed.responseMessage!=='string'||!['assertion','error','unknown'].includes(typed.errorType)||!Number.isSafeInteger(typed.sample_count)||typed.sample_count<1)throw new Error('Invalid replay error row');
      const key=JSON.stringify([typed.runner_id??null,typed.timestamp,typed.scenario_id,typed.scenario_ref??null,typed.executor,typed.label,typed.sample_kind??'transaction',typed.step_label??'',typed.responseCode,typed.responseMessage,typed.errorType]);const safe={...typed,responseCode:redactResultText(typed.responseCode),responseMessage:redactResultText(typed.responseMessage)};const old=replayErrors.get(key);if(old&&canonical(old)!==canonical(safe))throw new Error('Conflicting replay error rows');if(!old){reserveReplay(safe);writer.holdReplaySecond(timestamp,typed.executor,typed.scenario_id);replayErrors.set(key,safe);}
    }
  }
  return {
    aggregate, evidence, evidencePath, writer,
    async accept(event: SampleEvent) {
      if (event.kind === 'observation') {
        // ResultAggregator verifies the observation at the SDK boundary.
        const observation = event as unknown as SampleObservation;
        const normalized = shareableObservation(observation);
        normalized.timestampMs = await writer.add(normalized);
        aggregate.add(normalized);
        criteria?.add(normalized, countsUnmeasuredReplayConnect(event));
      } else if (event.kind === 'replay-unclassified') {
        const sample=event as unknown as HistoricalObservation;
        const observed=shareableObservation({...sample,outcome:'unclassified' as const});
        observed.timestampMs = await writer.add(observed); aggregate.addHistorical(observed); criteria?.add(observed, countsUnmeasuredReplayConnect(event));
      } else if (event.kind === 'replay-untimed') {
        aggregate.replayPending = true;
        if (managed) throw new Error('Managed v1 output does not support untimed observations');
        const problems = validate('scenario-kpi-untimed',inferVersion('scenario-kpi-untimed',event.row),event.row);
        if (problems.length) throw new Error(`Invalid untimed replay: ${problems.join('; ')}`);
        const row = event.row as UntimedKpiRow;
        const key = JSON.stringify([populationKey(row),row.outcome]);
        const old = replayUntimed.get(key);
        if (old && canonical(old) !== canonical(row)) throw new Error('Conflicting untimed replay rows');
        if (!old) { reserveReplay(row); replayUntimed.set(key,row); }
      } else if (event.kind === 'replay-aggregate' || event.kind === 'replay-error') {
        aggregate.replayPending = true;
        captureRow(event.row,event.kind==='replay-aggregate'?'kpi':'error');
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
            replayBytes = 0;
          }
        } finally { try { await writer.finalize(); } finally { await evidence.finish(); } }
        aggregate.replayPending = false;
      })();
      return done;
    },
  };
}
