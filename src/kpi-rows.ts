import type { SampleKind, SampleOutcome } from './results.js';

/** Historical wire rows are merged as weighted populations, never expanded into observations.
 * Callers must attach runner_id from the source envelope when mixing runner partitions.
 */
export interface HistoricalKpiRow {
  source_kind: 'kpi'; timestamp: number; scenario_id: string; scenario_ref?: string; executor: string;
  runner_id?: string; label: string; sample_kind?: SampleKind; step_label?: string;
  outcome?: SampleOutcome | 'all' | null; count: number;
  sum_rt_ms?: number; sumsq_rt_ms?: number; min_rt_ms?: number; max_rt_ms?: number;
  rt_hist?: Record<string, number>;
}
export interface HistoricalFilter {
  scenarioId?: string; scenarioRef?: string; executor?: string; label?: string; sampleKind?: SampleKind;
  stepLabel?: string; outcome?: SampleOutcome | 'all'; fromMs?: number; toMs?: number;
}
export interface HistoricalSummary {
  count: number | null; outcomes: Record<SampleOutcome, number> | null;
  segmentation: 'available' | 'unavailable';
  sumRtMs: number | null; sumsqRtMs: number | null; minRtMs: number | null; maxRtMs: number | null;
  avgRtSeconds: number | null; stddevRtMs: number | null;
  rtHist: Record<string, number> | null; p95Ms: number | null; p99Ms: number | null;
}
const allowed = ['passed', 'failed_error_code', 'failed_assertion'] as const;
const normalized = (row: HistoricalKpiRow) => row.outcome || 'all';
const groupKey = (row: HistoricalKpiRow, includeLabel = true) => JSON.stringify([
  row.runner_id ?? null, row.timestamp, row.scenario_id, row.scenario_ref ?? null, row.executor,
  row.sample_kind ?? 'transaction', row.step_label ?? null, ...(includeLabel ? [row.label] : []),
]);
function validate(row: HistoricalKpiRow): void {
  if (row.source_kind !== 'kpi' || !Number.isSafeInteger(row.timestamp) || row.timestamp < 0 || !Number.isSafeInteger(row.count) || row.count <= 0 || !row.scenario_id || !row.executor || !row.label) throw new TypeError('invalid historical KPI row');
  if (row.sample_kind && !['transaction', 'step', 'request'].includes(row.sample_kind)) throw new TypeError('invalid historical sample kind');
  if (normalized(row) !== 'all' && !allowed.includes(normalized(row) as SampleOutcome)) throw new TypeError('invalid historical outcome');
  for (const n of [row.sum_rt_ms, row.sumsq_rt_ms, row.min_rt_ms, row.max_rt_ms]) if (n !== undefined && (!Number.isFinite(n) || n < 0)) throw new TypeError('invalid historical moments');
  if (row.rt_hist) for (const [ms,n] of Object.entries(row.rt_hist)) if (!/^(0|[1-9]\d*)$/.test(ms) || !Number.isSafeInteger(n) || n <= 0) throw new TypeError('invalid historical histogram');
}
const same = (a: number, b: number) => Math.abs(a-b) <= 1e-9 * Math.max(1,Math.abs(a),Math.abs(b));
function equalHist(a: Record<string,number>, rows: HistoricalKpiRow[]): boolean {
  const merged: Record<string,number> = {};
  for (const row of rows) for (const [key,n] of Object.entries(row.rt_hist!)) merged[key] = (merged[key] ?? 0) + n;
  const keys = new Set([...Object.keys(a),...Object.keys(merged)]);
  return [...keys].every(k => (a[k] ?? 0) === (merged[k] ?? 0));
}
export function summarizeKpiRows(input: readonly HistoricalKpiRow[], filter: HistoricalFilter = {}): HistoricalSummary {
  for (const bound of [filter.fromMs,filter.toMs]) if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0 || bound % 1000)) throw new RangeError('window bounds must be whole seconds');
  if (filter.fromMs !== undefined && filter.toMs !== undefined && filter.fromMs > filter.toMs) throw new RangeError('invalid window');
  for (const row of input) validate(row);
  let rows = input.filter(r => (r.sample_kind ?? 'transaction') === (filter.sampleKind ?? 'transaction') &&
    (filter.scenarioId === undefined || r.scenario_id === filter.scenarioId) && (filter.scenarioRef === undefined || r.scenario_ref === filter.scenarioRef) &&
    (filter.executor === undefined || r.executor === filter.executor) && (filter.label === undefined || r.label === filter.label) &&
    (filter.stepLabel === undefined || r.step_label === filter.stepLabel) && (filter.fromMs === undefined || r.timestamp*1000 >= filter.fromMs) &&
    (filter.toMs === undefined || r.timestamp*1000 < filter.toMs));
  // When specific labels exist, the corresponding aggregate label is redundant.
  if (filter.label === undefined) {
    const hasLabels = new Set(rows.filter(r => r.label !== 'COMBINED').map(r => groupKey(r,false)));
    rows = rows.filter(r => r.label !== 'COMBINED' || !hasLabels.has(groupKey(r,false)));
  }
  const groups = new Map<string, HistoricalKpiRow[]>();
  for (const row of rows) { const key = groupKey(row); const group = groups.get(key) ?? []; group.push(row); groups.set(key,group); }
  let segmentation = true;
  const selected: HistoricalKpiRow[] = [];
  const totals: Record<SampleOutcome,number> = {passed:0, failed_error_code:0, failed_assertion:0};
  for (const group of groups.values()) {
    const byOutcome = new Map<string, HistoricalKpiRow>();
    for (const r of group) { const key = normalized(r); if (byOutcome.has(key)) throw new Error('duplicate or ambiguous historical KPI row'); byOutcome.set(key,r); }
    const all = byOutcome.get('all');
    const segmented = allowed.map(o => byOutcome.get(o)).filter((r): r is HistoricalKpiRow => !!r);
    const hasProof = !!all && segmented.length > 0 && segmented.reduce((n,r) => n+r.count,0) === all.count;
    if (all && segmented.length && !hasProof) throw new Error('inconsistent blended and segmented counts');
    if (hasProof && all) {
      for (const field of ['sum_rt_ms','sumsq_rt_ms'] as const) {
        if (all[field] !== undefined && segmented.every(r => r[field] !== undefined) && !same(all[field]!, segmented.reduce((n,r)=>n+r[field]!,0))) throw new Error('inconsistent blended and segmented moments');
      }
      if (all.rt_hist && segmented.every(r => r.rt_hist) && !equalHist(all.rt_hist,segmented)) throw new Error('inconsistent blended and segmented histogram');
    }
    if (!hasProof) segmentation = false;
    if (hasProof) for (const r of segmented) if (!filter.outcome || filter.outcome === 'all' || normalized(r) === filter.outcome) totals[normalized(r) as SampleOutcome] += r.count;
    if (filter.outcome && filter.outcome !== 'all') {
      if (hasProof) { const r = byOutcome.get(filter.outcome); if (r) selected.push(r); }
    } else if (all) selected.push(all);
    else if (segmented.length) selected.push(...segmented);
  }
  const unavailableSelection = !!filter.outcome && filter.outcome !== 'all' && !segmentation;
  const count = unavailableSelection ? null : selected.reduce((n,r) => n+r.count,0);
  const moments = count !== null && count > 0 && selected.every(r => r.sum_rt_ms !== undefined && r.sumsq_rt_ms !== undefined && r.min_rt_ms !== undefined && r.max_rt_ms !== undefined);
  const sum = moments ? selected.reduce((n,r) => n+r.sum_rt_ms!,0) : null;
  const sumsq = moments ? selected.reduce((n,r) => n+r.sumsq_rt_ms!,0) : null;
  const histogramAvailable = count !== null && count > 0 && selected.every(r => r.rt_hist && Object.values(r.rt_hist).reduce((n,v)=>n+v,0) === r.count);
  const hist: Record<string,number> = {};
  if (histogramAvailable) for (const row of selected) for (const [ms,n] of Object.entries(row.rt_hist!)) hist[ms] = (hist[ms] ?? 0) + n;
  const percentile = (q:number): number | null => {
    if (!histogramAvailable || count === null) return null;
    let n=0; for (const [ms,weight] of Object.entries(hist).sort(([a],[b]) => Number(a)-Number(b))) { n+=weight; if (n >= count*q) return Number(ms); }
    return null;
  };
  return {count, outcomes: segmentation ? totals : null, segmentation: segmentation ? 'available' : 'unavailable',
    sumRtMs: sum, sumsqRtMs: sumsq,
    minRtMs: moments ? Math.min(...selected.map(r => r.min_rt_ms!)) : null,
    maxRtMs: moments ? Math.max(...selected.map(r => r.max_rt_ms!)) : null,
    avgRtSeconds: sum !== null && count ? sum/count/1000 : null,
    stddevRtMs: sum !== null && sumsq !== null && count ? Math.sqrt(Math.max(0,sumsq/count-(sum/count)**2)) : null,
    rtHist: histogramAvailable ? hist : null, p95Ms: percentile(.95), p99Ms: percentile(.99)};
}
