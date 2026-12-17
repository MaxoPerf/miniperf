import { isUntimedMarker, populationKey, type UntimedKpiRow, type UntimedMarker } from './untimed.js';
import type { HistoricalErrorRow } from './results.js';
import type { HistoricalKpiRow } from './kpi-rows.js';
import { redactResultCodes, redactResultText } from './ldjson.js';
import { inferVersion, validate } from './schemas/index.js';
import { isObject } from './plan.js';

// Both manifest preflight and output use the same schema, identity and duplicate rules.
export function replayRows(managed: boolean, hold?: (second: number, executor: string, scenarioId: string) => void) {
  const replayKpis = new Map<string, HistoricalKpiRow | UntimedMarker>(),
    replayErrors = new Map<string, HistoricalErrorRow & Record<string, unknown>>();
  let replayBytes = 0;
  const replayUntimed = new Map<string, UntimedKpiRow>();
  function reserveReplay(row: unknown) {
    const bytes = Buffer.byteLength(JSON.stringify(row));
    if (replayKpis.size + replayErrors.size + replayUntimed.size >= 100000 || replayBytes + bytes > 64 * 1024 * 1024)
      throw new Error('Replay row capacity exceeded');
    replayBytes += bytes;
  }
  function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (isObject(value))
      return `{${Object.keys(value)
        .sort()
        .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`)
        .join(',')}}`;
    return JSON.stringify(value) ?? 'null';
  }
  function captureRow(value: unknown, kind: 'kpi' | 'error') {
    if (!isObject(value)) throw new Error('Invalid replay row');
    const id = kind === 'kpi' ? 'scenario-kpi' : 'scenario-error';
    const problems = validate(id, inferVersion(id, value), value);
    if (problems.length) throw new Error(`Invalid replay row: ${problems.join('; ')}`);
    const timestamp =
      typeof value.timestamp === 'number' ? value.timestamp : Date.parse(String(value.timestamp)) / 1000;
    if (!Number.isSafeInteger(timestamp) || timestamp < 0)
      throw new Error('Replay timestamp must be whole epoch seconds');
    const row = { ...value, timestamp };
    if (kind === 'kpi') {
      if (managed && isUntimedMarker(row)) throw new Error('Managed v1 output does not support untimed observations');
      const typed = redactResultCodes(row) as unknown as HistoricalKpiRow;
      const key = JSON.stringify([
        typed.runner_id ?? null,
        typed.timestamp,
        typed.scenario_id,
        typed.scenario_ref ?? null,
        typed.executor,
        typed.label,
        typed.sample_kind ?? 'transaction',
        typed.step_label ?? '',
        typed.outcome ?? 'all',
      ]);
      const old = replayKpis.get(key);
      if (old && canonical(old) !== canonical(typed)) throw new Error('Conflicting replay KPI rows');
      if (!old) {
        reserveReplay(typed);
        hold?.(timestamp, typed.executor, typed.scenario_id);
        replayKpis.set(key, typed);
        return typed;
      }
    } else {
      const typed = row as unknown as HistoricalErrorRow & Record<string, unknown>;
      if (
        typeof typed.scenario_id !== 'string' ||
        typeof typed.executor !== 'string' ||
        typeof typed.label !== 'string' ||
        typeof typed.responseCode !== 'string' ||
        typeof typed.responseMessage !== 'string' ||
        !['assertion', 'error', 'unknown'].includes(typed.errorType) ||
        !Number.isSafeInteger(typed.sample_count) ||
        typed.sample_count < 1
      )
        throw new Error('Invalid replay error row');
      const key = JSON.stringify([
        typed.runner_id ?? null,
        typed.timestamp,
        typed.scenario_id,
        typed.scenario_ref ?? null,
        typed.executor,
        typed.label,
        typed.sample_kind ?? 'transaction',
        typed.step_label ?? '',
        typed.responseCode,
        typed.responseMessage,
        typed.errorType,
      ]);
      const safe = {
        ...typed,
        responseCode: redactResultText(typed.responseCode),
        responseMessage: redactResultText(typed.responseMessage),
      };
      const old = replayErrors.get(key);
      if (old && canonical(old) !== canonical(safe)) throw new Error('Conflicting replay error rows');
      if (!old) {
        reserveReplay(safe);
        hold?.(timestamp, typed.executor, typed.scenario_id);
        replayErrors.set(key, safe);
        return safe;
      }
    }
  }
  function captureUntimed(row: UntimedKpiRow) {
    const key = JSON.stringify([populationKey(row), row.outcome]);
    const old = replayUntimed.get(key);
    if (old && canonical(old) !== canonical(row)) throw new Error('Conflicting untimed replay rows');
    if (!old) {
      reserveReplay(row);
      replayUntimed.set(key, row);
    }
  }
  return { captureRow, captureUntimed, replayKpis, replayErrors, replayUntimed };
}
