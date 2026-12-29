import {combineResponseCodes, remainingResponseCodes, validateResponseCodes, type ResponseCodes} from './kpi-response-codes.js';
import {readGauges, type GaugeRow, type GaugeState} from './kpi-gauges.js';
import {combineNativeMetrics, latencySamples} from './kpi-native-metrics.js';
import { expandOutcomeRows } from './outcome-segments.js';
import type { SampleKind, SampleOutcome } from './results.js';

/** Historical wire rows are merged as weighted populations, never expanded into observations.
 * Callers must attach runner_id from the source envelope when mixing runner partitions.
 */
export interface HistoricalKpiRow extends GaugeRow {
  response_code_counts?: ResponseCodes;
  Latency?:number|null; Connect?:number|null;
  source_kind: 'kpi'; timestamp: number; scenario_id: string; scenario_ref?: string; executor: string;
  avg_lt?: number|null; avg_ct?: number|null; bytes?: number|null;
  /** Samples behind avg_lt, when fewer than count. */
  latency_count?: number;
  runner_id?: string; label: string; sample_kind?: SampleKind; step_label?: string;
  outcome?: SampleOutcome | 'all' | null; count: number; succ?: number; fail?: number;
  sum_rt_ms?: number; sumsq_rt_ms?: number; min_rt_ms?: number; max_rt_ms?: number;
  rt_hist?: Record<string, number>;
}
export interface HistoricalFilter {
  scenarioId?: string; scenarioRef?: string; executor?: string; label?: string; sampleKind?: SampleKind;
  stepLabel?: string; outcome?: SampleOutcome | 'all'; fromMs?: number; toMs?: number;
}
export interface HistoricalSummary extends GaugeState {
  responseCodes: ResponseCodes | null;
  concurrency:number|null;
  count: number | null; outcomes: Record<SampleOutcome, number> | null;
  avgLatencySeconds: number|null; avgConnectSeconds: number|null; bytes:number|null;
  segmentation: 'available' | 'unavailable';
  knownOutcomes: Record<SampleOutcome, number>; knownFailures: number; unknownVerdicts: number;
  sumRtMs: number | null; sumsqRtMs: number | null; minRtMs: number | null; maxRtMs: number | null;
  avgRtSeconds: number | null; stddevRtMs: number | null;
  rtHist: Record<string, number> | null; p95Ms: number | null; p99Ms: number | null;
}
const allowed = ['passed', 'failed_error_code', 'failed_assertion'] as const;
/** How many samples stand behind a row's latency. A row without one is unknown, unless all its samples failed: they had no answer. */
export function latencyCount(row: {avg_lt?:number|null; Latency?:number|null; latency_count?:number; count:number; outcome?:string|null; succ?:number; fail?:number}): number|undefined {
  if (row.avg_lt != null || row.Latency != null) return row.latency_count ?? row.count;
  const failed = row.outcome && row.outcome !== 'all' ? row.outcome !== 'passed' : row.succ === 0 && row.fail === row.count;
  return failed ? 0 : undefined;
}
const normalized = (row: HistoricalKpiRow) => row.outcome || 'all';
const groupKey = (row: HistoricalKpiRow, includeLabel = true) => JSON.stringify([
  row.runner_id ?? null, row.timestamp, row.scenario_id, row.scenario_ref ?? null, row.executor,
  row.sample_kind ?? 'transaction', row.step_label || null, ...(includeLabel ? [row.label] : []),
]);
export function independentKpiRows(rows: readonly HistoricalKpiRow[]): HistoricalKpiRow[] {
  const named = new Set(rows.filter(row => row.label !== 'COMBINED').map(row => groupKey(row,false)));
  return rows.filter(row => row.label !== 'COMBINED' || !named.has(groupKey(row,false)));
}
function validate(row: HistoricalKpiRow): void {
  if (row.source_kind !== 'kpi' || !Number.isSafeInteger(row.timestamp) || row.timestamp < 0 || !Number.isSafeInteger(row.count) || row.count <= 0 || !row.scenario_id || !row.executor || !row.label) throw new TypeError('invalid historical KPI row');
  if (row.sample_kind && !['transaction', 'step', 'request'].includes(row.sample_kind)) throw new TypeError('invalid historical sample kind');
  if (normalized(row) !== 'all' && !allowed.includes(normalized(row) as SampleOutcome)) throw new TypeError('invalid historical outcome');
  for (const n of [row.sum_rt_ms, row.sumsq_rt_ms, row.min_rt_ms, row.max_rt_ms]) if (n !== undefined && (!Number.isFinite(n) || n < 0)) throw new TypeError('invalid historical moments');
  readGauges(row);
  validateResponseCodes(row);
  for (const n of [row.Latency,row.Connect,row.avg_lt,row.avg_ct,row.bytes]) if (n != null && (!Number.isFinite(n) || n < 0)) throw new TypeError('Invalid historical native KPI metric');
  if (row.latency_count !== undefined && (!Number.isSafeInteger(row.latency_count) || row.latency_count <= 0 || row.latency_count > row.count))
    throw new TypeError('Invalid historical latency count');
  if (row.rt_hist) for (const [ms,n] of Object.entries(row.rt_hist)) if (!/^(0|[1-9]\d*)$/.test(ms) || !Number.isSafeInteger(n) || n <= 0) throw new TypeError('invalid historical histogram');
}
const same = (a: number, b: number) => Math.abs(a-b) <= 1e-9 * Math.max(1,Math.abs(a),Math.abs(b));
function verifySubsets(all: HistoricalKpiRow, subsets: HistoricalKpiRow[], complete: boolean): void {
  remainingResponseCodes(all,subsets);
  for (const field of ['sum_rt_ms','sumsq_rt_ms'] as const) {
    if (all[field] === undefined) continue;
    const measured = subsets.filter(row => row[field] !== undefined);
    const sum = measured.reduce((n, row) => n + row[field]!, 0);
    if (!same(all[field]!, sum) && (sum > all[field]! || (complete && measured.length === subsets.length)))
      throw Error('inconsistent blended and segmented moments');
  }
  if (!all.rt_hist) return;
  const merged: Record<string,number> = {};
  for (const row of subsets) for (const [ms,n] of Object.entries(row.rt_hist ?? {})) merged[ms]=(merged[ms]??0)+n;
  const compareAll = complete && subsets.every(row => row.rt_hist);
  for (const ms of new Set([...Object.keys(all.rt_hist),...Object.keys(merged)])) {
    const total=all.rt_hist[ms]??0, part=merged[ms]??0;
    if (part>total || (compareAll && part!==total)) throw Error('inconsistent blended and segmented histogram');
  }
}
function hasFullHistogram(row: HistoricalKpiRow): row is HistoricalKpiRow & {rt_hist: Record<string, number>} {
  return !!row.rt_hist && Object.values(row.rt_hist).reduce((sum, weight) => sum + weight, 0) === row.count;
}
// A mixed bucket's passed distribution can also be proven by removing every classified failure.
function passedPopulation(all: HistoricalKpiRow, passed: HistoricalKpiRow | undefined, failures: HistoricalKpiRow[]): HistoricalKpiRow {
  const count = all.succ!;
  const exact = passed?.count === count ? passed : undefined;
  if (count === all.count) {
    if (!exact) return all;
    return {...all, ...exact, rt_hist:hasFullHistogram(exact) ? exact.rt_hist : all.rt_hist};
  }
  let result: HistoricalKpiRow = exact ?? {source_kind:all.source_kind, timestamp:all.timestamp, scenario_id:all.scenario_id,
    executor:all.executor, label:all.label, outcome:'passed', count};
  const allFailures = failures.reduce((n,row) => n + row.count, 0) === all.fail;
  if (!result.response_code_counts && all.response_code_counts && allFailures && failures.every(row => row.response_code_counts))
    result = {...result,response_code_counts:remainingResponseCodes(all,failures)};
  if (exact && hasFullHistogram(exact)) return result;
  if (!hasFullHistogram(all) || !allFailures || !failures.every(hasFullHistogram)) return result;
  const hist = {...all.rt_hist};
  for (const row of failures) for (const [ms,weight] of Object.entries(row.rt_hist)) {
    hist[ms] -= weight;
    if (!hist[ms]) delete hist[ms];
  }
  return {...result, rt_hist:hist};
}
export function summarizeKpiRows(input: readonly HistoricalKpiRow[], filter: HistoricalFilter = {}): HistoricalSummary {
  for (const bound of [filter.fromMs,filter.toMs]) if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0 || bound % 1000)) throw new RangeError('window bounds must be whole seconds');
  if (filter.fromMs !== undefined && filter.toMs !== undefined && filter.fromMs > filter.toMs) throw new RangeError('invalid window');
  input = expandOutcomeRows(input);
  for (const row of input) validate(row);
  let rows = input.filter(r => (r.sample_kind ?? 'transaction') === (filter.sampleKind ?? 'transaction') &&
    (filter.scenarioId === undefined || r.scenario_id === filter.scenarioId) && (filter.scenarioRef === undefined || r.scenario_ref === filter.scenarioRef) &&
    (filter.executor === undefined || r.executor === filter.executor) && (filter.label === undefined || r.label === filter.label) &&
    (filter.stepLabel === undefined || (r.step_label ?? '') === filter.stepLabel) && (filter.fromMs === undefined || r.timestamp*1000 >= filter.fromMs) &&
    (filter.toMs === undefined || r.timestamp*1000 < filter.toMs));
  // When specific labels exist, the corresponding aggregate label is redundant.
  if (filter.label === undefined) rows = independentKpiRows(rows);
  const groups = new Map<string, HistoricalKpiRow[]>();
  for (const row of rows) { const key = groupKey(row); const group = groups.get(key) ?? []; group.push(row); groups.set(key,group); }
  let segmentation = true, knownFailures=0, unknownVerdicts=0;
  const requested = filter.outcome && filter.outcome !== 'all' ? filter.outcome : undefined;
  const selected: HistoricalKpiRow[] = [];
  const totals: Record<SampleOutcome,number> = {passed:0, failed_error_code:0, failed_assertion:0};
  for (const group of groups.values()) {
    const byOutcome = new Map<string, HistoricalKpiRow>();
    for (const r of group) { const key = normalized(r); if (byOutcome.has(key)) throw new Error('duplicate or ambiguous historical KPI row'); byOutcome.set(key,r); }
    let all = byOutcome.get('all');
    const segmented = allowed.map(o => byOutcome.get(o)).filter((r): r is HistoricalKpiRow => !!r);
    const classifiedCount = segmented.reduce((n,r)=>n+r.count,0);
    const passed = byOutcome.get('passed'), failed = classifiedCount-(passed?.count??0);
    const complete = !!all && classifiedCount === all.count;
    // The pinned producer's succ and fail are counts, even when the JSON values use decimal notation.
    const verdicts = !!all && Number.isSafeInteger(all.succ) && Number.isSafeInteger(all.fail) &&
      all.succ! >= 0 && all.fail! >= 0 && all.succ! + all.fail! === all.count;
    if (all && segmented.length) {
      if (classifiedCount > all.count || (!complete && !verdicts) ||
          (verdicts && ((passed?.count??0)>all.succ! || failed>all.fail!)))
        throw Error('inconsistent blended and segmented counts');
      verifySubsets(all,segmented,complete);
      if (complete && !all.response_code_counts) {
        const codes = combineResponseCodes(segmented.map(row => row.response_code_counts));
        if (codes) all = {...all,response_code_counts:codes};
      }
    }
    const classesKnown = complete || (verdicts && failed===all!.fail);
    if (!requested) {
      if (all) selected.push(all); else selected.push(...segmented);
      if (!classesKnown) segmentation=false;
      for (const row of segmented) totals[normalized(row) as SampleOutcome]+=row.count;
      if (verdicts) totals.passed+=all!.succ!-(passed?.count??0);
      knownFailures+=verdicts ? all!.fail! : failed;
      unknownVerdicts+=all && !verdicts ? all.count-classifiedCount : 0;
      continue;
    }
    if (requested === 'passed' && verdicts) {
      const expected=all!.succ!;
      totals.passed+=expected;
      if (expected) selected.push(passedPopulation(all!, passed, segmented.filter(row => row.outcome !== 'passed')));
    } else if (classesKnown) {
      const row=byOutcome.get(requested);
      if (row) { selected.push(row); totals[requested]+=row.count; if(requested!=='passed')knownFailures+=row.count; }
    } else segmentation=false;
  }
  const unavailableSelection = !!requested && !segmentation;
  const count = unavailableSelection ? null : selected.reduce((n,r)=>n+r.count,0);
  const moments = count !== null && count > 0 && selected.every(r => r.sum_rt_ms !== undefined && r.sumsq_rt_ms !== undefined && r.min_rt_ms !== undefined && r.max_rt_ms !== undefined);
  // Native worker reports can supply totals without a variance or extremes.
  const sum = count && selected.every(r=>r.sum_rt_ms!==undefined) ? selected.reduce((n,r) => n+r.sum_rt_ms!,0) : null;
  const sumsq = moments ? selected.reduce((n,r) => n+r.sumsq_rt_ms!,0) : null;
  const histogramAvailable = count !== null && count > 0 && selected.every(hasFullHistogram);
  const hist: Record<string,number> = {};
  if (histogramAvailable) for (const row of selected) for (const [ms,n] of Object.entries(row.rt_hist!)) hist[ms] = (hist[ms] ?? 0) + n;
  const percentile = (q:number): number | null => {
    if (!histogramAvailable || count === null) return null;
    let n=0; for (const [ms,weight] of Object.entries(hist).sort(([a],[b]) => Number(a)-Number(b))) { n+=weight; if (n >= count*q) return Number(ms); }
    return null;
  };
  const metrics = combineNativeMetrics((unavailableSelection ? [] : selected).map(row => ({...readGauges(row),count:row.count, responseCodes:row.response_code_counts ?? null,
    ...(latencyCount(row) !== undefined && {[latencySamples]:latencyCount(row)}),
    bytes:row.bytes ?? null, avgLatencySeconds:row.avg_lt ?? (row.Latency == null ? null : row.Latency/1000), avgConnectSeconds:row.avg_ct ?? (row.Connect == null ? null : row.Connect/1000)})));
  return {...metrics, count, knownOutcomes:totals, knownFailures, unknownVerdicts, outcomes: segmentation ? totals : null, segmentation: segmentation ? 'available' : 'unavailable',
    sumRtMs: sum, sumsqRtMs: sumsq,
    // Math.min(...rows) overflows the stack on a long replay.
    minRtMs: moments ? selected.reduce((n,r) => Math.min(n,r.min_rt_ms!),Infinity) : null,
    maxRtMs: moments ? selected.reduce((n,r) => Math.max(n,r.max_rt_ms!),-Infinity) : null,
    avgRtSeconds: sum !== null && count ? sum/count/1000 : null,
    stddevRtMs: sum !== null && sumsq !== null && count ? Math.sqrt(Math.max(0,sumsq/count-(sum/count)**2)) : null,
    rtHist: histogramAvailable ? hist : null, p95Ms: percentile(.95), p99Ms: percentile(.99)};
}
