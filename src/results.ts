import {reportSecond} from './executors/jtl-consolidation.js';
import { ReplayConcurrency, replayGauge, type ReplayGauge } from './replay-concurrency.js';
import {gaugeReadings, newerGauge, type GaugeReading, type GaugeState} from './kpi-gauges.js';
import {combineNativeMetrics, latencySamples} from './kpi-native-metrics.js';
import { expandOutcomeRows } from './outcome-segments.js';
import type { UntimedKpiRow } from './untimed.js';
import { transactionHistogramBin } from './hdr.js';
import { independentKpiRows, summarizeKpiRows, type HistoricalKpiRow } from './kpi-rows.js';
/** Canonical observations use epoch milliseconds and measured response time in milliseconds. */
export const sampleKinds = Object.freeze(['transaction', 'step', 'request'] as const);
export type SampleKind = (typeof sampleKinds)[number];
export type SampleOutcome = 'passed' | 'failed_error_code' | 'failed_assertion';
export interface SampleObservation {
  timestampMs: number;
  scenarioId: string;
  scenarioRef?: string;
  executor: string;
  label: string;
  sampleKind: SampleKind;
  stepLabel?: string;
  outcome: SampleOutcome;
  /** Null means the timing is unavailable, rather than a measured zero. */
  elapsedMs: number | null;
  /** Elapsed time including the AI inference and AI tool time that elapsedMs leaves out. */
  wallMs?: number;
  error?: { code: string; message: string };
  responseCode?: string; bytes?: number; latencyMs?: number; connectMs?: number;
  concurrency?: number; partitionId?: string;
  /** The label as written, when `label` or `stepLabel` was rendered from references. */
  labelTemplate?: string; stepLabelTemplate?: string;
  [replayGauge]?: ReplayGauge;
}
export type HistoricalObservation = Omit<SampleObservation, 'outcome'> & { outcome: 'unclassified'; failureObserved?: boolean };
export type MeasuredObservation = SampleObservation | HistoricalObservation;
export interface ResultFilter {
  scenarioId?: string; scenarioRef?: string; executor?: string; label?: string;
  sampleKind?: SampleKind; stepLabel?: string; outcome?: SampleOutcome | 'all';
  /** Inclusive/exclusive UTC epoch bounds, aligned to whole seconds. */
  fromMs?: number; toMs?: number;
}
export const partialCodes = Symbol('response codes of some samples');
export interface ResultSummary extends GaugeState {
  selectionUnavailable?: boolean;
  count: number;
  outcomes: Record<SampleOutcome, number>;
  knownFailures: number;
  unclassified: number;
  unknownVerdicts: number;
  sumRtMs: number | null; sumsqRtMs: number | null; minRtMs: number | null; maxRtMs: number | null;
  avgRtSeconds: number | null; stddevRtMs: number | null;
  rtHist: Record<string, number> | null; p95Ms: number | null; p99Ms: number | null;
  timingAvailable: boolean;
  responseCodes: Record<string, number> | null; bytes: number | null;
  /** The codes that are known when some samples have none. A lower bound for each code, never serialized. */
  [partialCodes]?: Record<string, number>;
  [latencySamples]?: number;
  avgLatencySeconds: number | null; avgConnectSeconds: number | null; concurrency: number | null;
  errors: { code: string; message: string; count: number }[];
  runFailures: string[];
}
export interface ResultBucket extends ResultSummary {
  timestampMs: number; scenarioId: string; scenarioRef?: string; executor: string;
  label: string; sampleKind: SampleKind; stepLabel?: string; outcome: SampleOutcome | 'all';
}
export interface FailureGroup { scenarioId: string; scenarioRef?: string; row: string; code: string; message: string; count: number; lastMs: number }
interface ScenarioLabels { scenarioRef?: string; executor: string; labels: Set<string>; multipleExecutors?: boolean }
interface Bucket {
  timestampMs: number; scenarioId: string; scenarioRef?: string; executor: string; label: string;
  sampleKind: SampleKind; stepLabel?: string; outcome: SampleOutcome | 'unclassified';
  unclassifiedFailures: number;
  rollupAlias?: boolean;
  /** Set on a run total folded from several seconds: timestampMs is its first second. */
  lastMs?: number;
  count: number; measured: number; sum: number; sumsq: number; min: number; max: number;
  codes: Map<string, number>; codesCount: number; bytesCount: number; bytesSum: number;
  latencyCount: number; latencySum: number; connectCount: number; connectSum: number;
  concurrencyCount: number; gauges: Map<string, GaugeReading>;
  hist: Map<number, number>; errors: Map<string, { code: string; message: string; count: number }>;
}
type BucketScope = Pick<Bucket,'timestampMs'|'lastMs'|'scenarioId'|'scenarioRef'|'executor'|'label'|'sampleKind'|'stepLabel'>;
interface Population {scope: BucketScope; fresh: Bucket[]; retained: HistoricalKpiRow[]; errors: HistoricalErrorRow[]}
type Interval = Pick<ResultBucket,'timestampMs'|'label'> & ResultSummary;

function retainedScope(row: HistoricalKpiRow | HistoricalErrorRow): BucketScope {
  return {timestampMs:row.timestamp*1000, scenarioId:row.scenario_id, scenarioRef:row.scenario_ref,
    executor:row.executor, label:row.label, sampleKind:row.sample_kind ?? 'transaction', stepLabel:row.step_label || undefined};
}
const errorDimension = (e: HistoricalErrorRow) => JSON.stringify([e.timestamp,e.scenario_id,e.scenario_ref,e.executor,
  e.runner_id ?? null,e.sample_kind ?? 'transaction',e.step_label || null,e.responseCode,e.responseMessage,e.errorType]);
function independentErrors(rows: readonly HistoricalErrorRow[]): HistoricalErrorRow[] {
  const named = new Set(rows.filter(row => row.label !== 'COMBINED').map(errorDimension));
  return rows.filter(row => row.label !== 'COMBINED' || !named.has(errorDimension(row)));
}
const outcomes: readonly SampleOutcome[] = ['passed', 'failed_error_code', 'failed_assertion'];
// Length prefixes keep labels that contain separators apart, and '-' marks a missing value.
const part = (value: string | undefined) => value == null ? '-' : `${value.length}:${value}`;
const keyOf = (b: Pick<Bucket, 'timestampMs' | 'scenarioId' | 'scenarioRef' | 'executor' | 'label' | 'sampleKind' | 'stepLabel' | 'outcome'>) =>
  `${b.timestampMs} ${b.outcome} ${b.sampleKind} ${part(b.scenarioId)}${part(b.scenarioRef)}${part(b.executor)}${part(b.label)}${part(b.stepLabel)}`;
// Python's reference producer rounds integer millisecond bins using ties-to-even.
function roundEven(value: number): number {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + (lower % 2) : Math.round(value);
}
function blank(source: Pick<Bucket, 'timestampMs' | 'scenarioId' | 'scenarioRef' | 'executor' | 'label' | 'sampleKind' | 'stepLabel' | 'outcome'>): Bucket {
  return { ...source, unclassifiedFailures:0, count: 0, measured: 0, sum: 0, sumsq: 0, min: Infinity, max: -Infinity, codes: new Map(), codesCount: 0, bytesCount: 0, bytesSum: 0, latencyCount: 0, latencySum: 0, connectCount: 0, connectSum: 0, concurrencyCount: 0, gauges: new Map(), hist: new Map(), errors: new Map() };
}
function accumulate(target: Bucket, source: Bucket): void {
  target.unclassifiedFailures += source.unclassifiedFailures;
  target.count += source.count; target.measured += source.measured;
  target.sum += source.sum; target.sumsq += source.sumsq;
  target.min = Math.min(target.min, source.min); target.max = Math.max(target.max, source.max);
  target.codesCount += source.codesCount; target.bytesCount += source.bytesCount; target.bytesSum += source.bytesSum;
  target.latencyCount += source.latencyCount; target.latencySum += source.latencySum; target.connectCount += source.connectCount; target.connectSum += source.connectSum; target.concurrencyCount += source.concurrencyCount;
  for (const [code, n] of source.codes) target.codes.set(code, (target.codes.get(code) ?? 0) + n);
  for (const [id, gauge] of source.gauges) updateGauge(target.gauges, id, gauge);
  for (const [ms, count] of source.hist) target.hist.set(ms, (target.hist.get(ms) ?? 0) + count);
  for (const [key, error] of source.errors) {
    const existing = target.errors.get(key);
    if (existing) existing.count += error.count;
    else target.errors.set(key, { ...error });
  }
}
function updateGauge(gauges: Bucket['gauges'], id: string, value: GaugeReading): void {
  const old = gauges.get(id);
  if (!old || newerGauge(value,old)) gauges.set(id, { ...value });
}
function summarize(buckets: readonly Bucket[], failures: readonly string[]): ResultSummary {
  let unclassified=0, unclassifiedFailures=0;
  let count = 0, measured = 0, sum = 0, sumsq = 0, min = Infinity, max = -Infinity;
  let codesCount = 0, bytesCount = 0, bytesSum = 0, latencyCount = 0, latencySum = 0, connectCount = 0, connectSum = 0, concurrencyCount = 0;
  const codes = new Map<string, number>(); const gauges: Bucket['gauges'] = new Map();
  const hist = new Map<number, number>();
  const groupedErrors = new Map<string, { code: string; message: string; count: number }>();
  const totals: Record<SampleOutcome, number> = { passed: 0, failed_error_code: 0, failed_assertion: 0 };
  // A sample without a latency that did not fail: the mean of the others would not be the mean.
  let unmeasured = false;
  for (const b of buckets) {
    unmeasured ||= b.latencyCount < b.count && (b.outcome === 'passed' || b.outcome === 'unclassified' && b.unclassifiedFailures < b.count);
    count += b.count; measured += b.measured; sum += b.sum; sumsq += b.sumsq;
    min = Math.min(min, b.min); max = Math.max(max, b.max);
    if (b.outcome === 'unclassified') { unclassified+=b.count; unclassifiedFailures+=b.unclassifiedFailures; }
    else totals[b.outcome] += b.count;
    codesCount += b.codesCount; bytesCount += b.bytesCount; bytesSum += b.bytesSum; latencyCount += b.latencyCount; latencySum += b.latencySum; connectCount += b.connectCount; connectSum += b.connectSum; concurrencyCount += b.concurrencyCount;
    for (const [code, n] of b.codes) codes.set(code, (codes.get(code) ?? 0) + n);
    for (const [id, gauge] of b.gauges) updateGauge(gauges, id, gauge);
    for (const [ms, n] of b.hist) hist.set(ms, (hist.get(ms) ?? 0) + n);
    for (const [key, error] of b.errors) {
      const existing = groupedErrors.get(key);
      if (existing) existing.count += error.count;
      else groupedErrors.set(key, { ...error });
    }
  }
  const available = count > 0 && measured === count;
  const entries = [...hist.entries()].sort(([a], [b]) => a - b);
  const percentile = (q: number): number | null => {
    if (!available) return null;
    let n = 0;
    for (const [ms, weight] of entries) { n += weight; if (n >= q * count) return ms; }
    return null;
  };
  return { count, outcomes: totals, knownFailures:totals.failed_assertion+totals.failed_error_code+unclassifiedFailures, unclassified, unknownVerdicts:unclassified-unclassifiedFailures, timingAvailable: available,
    responseCodes: count > 0 && codesCount === count ? Object.fromEntries([...codes].sort()) : null,
    ...(codesCount < count && {[partialCodes]:Object.fromEntries([...codes].sort())}),
    bytes: count > 0 && bytesCount === count ? bytesSum : null,
    // A failed request without an answer has no latency, and the mean is over the others.
    avgLatencySeconds: latencyCount && !unmeasured ? latencySum / latencyCount / 1000 : null,
    ...(latencyCount < count && !unmeasured && {[latencySamples]:latencyCount}),
    avgConnectSeconds: count > 0 && connectCount === count ? connectSum / count / 1000 : null,
    ...(count > 0 && concurrencyCount === count && {[gaugeReadings]:[...gauges.values()]}),
    concurrency: count > 0 && concurrencyCount === count ? [...gauges.values()].reduce((sum, gauge) => sum + gauge.value, 0) : null,
    sumRtMs: available ? sum : null, sumsqRtMs: available ? sumsq : null,
    minRtMs: available ? min : null, maxRtMs: available ? max : null,
    avgRtSeconds: available ? sum / count / 1000 : null,
    stddevRtMs: available ? Math.sqrt(Math.max(0, sumsq / count - (sum / count) ** 2)) : null,
    rtHist: available ? Object.fromEntries(entries.map(([ms, n]) => [String(ms), n])) : null,
    p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    errors: [...groupedErrors.values()].sort((a, b) => a.code.localeCompare(b.code) || a.message.localeCompare(b.message)),
    runFailures: [...failures] };
}

/** A percentile read from a summary's stored histogram, for quantiles it does not carry. */
export function percentileOf(summary: ResultSummary | undefined, q: number): number | null {
  if (!summary?.rtHist || summary.selectionUnavailable) return null;
  const entries = Object.entries(summary.rtHist).sort(([a], [b]) => Number(a) - Number(b));
  const total = entries.reduce((n, [, weight]) => n + weight, 0);
  let seen = 0;
  for (const [ms, weight] of entries) { seen += weight; if (seen >= q * total) return Number(ms); }
  return null;
}

/** Seconds a live run keeps at one-second resolution for current windows and late intervals. */
export const liveWindowMs = 600_000;
/** Keeps mergeable per-second populations. Never ingest both blended and outcome rows. */
export class ResultAggregator {
  private readonly replayConcurrency = new ReplayConcurrency();
  private gaugeSequence = 0;
  rampDurationMs = 0;
  /** Staged replay rows can change any transaction label and second until finalization. */
  replayPending = false;
  /** Zero keeps every second. A live run sets this so memory does not grow with its duration. */
  liveWindowMs = 0;
  private foldedBeforeMs = 0;
  private newestMs = 0;
  /** Fold earlier seconds into run totals per dimension. Totals, histograms and the
   * ramp-up boundary stay exact; windows that would split a total become unavailable. */
  compactBefore(timestampMs: number, boundaryMs = this.cumulativeStartMs): void {
    this.foldedBeforeMs = Math.max(this.foldedBeforeMs,timestampMs);
    for (const [key,b] of this.data) {
      if (b.lastMs !== undefined || b.timestampMs >= timestampMs) continue;
      const measured = boundaryMs !== undefined && b.timestampMs >= boundaryMs;
      const total = JSON.stringify(['total',measured,b.scenarioId,b.scenarioRef ?? null,b.executor,b.label,b.sampleKind,
        b.stepLabel ?? null,b.outcome,b.rollupAlias ?? null]);
      let dest = this.data.get(total);
      if (!dest) { dest = {...blank(b), lastMs:b.timestampMs}; this.data.set(total,dest); }
      dest.timestampMs = Math.min(dest.timestampMs,b.timestampMs);
      dest.lastMs = Math.max(dest.lastMs!,b.timestampMs);
      accumulate(dest,b);
      this.data.delete(key);
    }
  }
  private get folded(): boolean { return [...this.data.values()].some(b => b.lastMs !== undefined); }
  private firstTransactionMs = Infinity;
  get cumulativeStartMs(): number | undefined {
    return this.rampDurationMs && Number.isFinite(this.firstTransactionMs)
      ? this.firstTransactionMs + Math.ceil(this.rampDurationMs/1000)*1000 : undefined;
  }
  private noteSecond(kind:SampleKind, timestampMs:number):void {
    if (kind==='transaction') this.firstTransactionMs=Math.min(this.firstTransactionMs,timestampMs);
  }
  constructor(private readonly runnerId?: string, private readonly nextGaugeSequence = () => ++this.gaugeSequence) {}
  private readonly data = new Map<string, Bucket>();
  private readonly failures: string[] = [];
  private historical: HistoricalKpiRow[] = [];
  private historicalErrors: HistoricalErrorRow[] = [];
  /** Metadata for interactive selection, without computing historical percentiles. */
  transactionIndex(outcome: 'all' | SampleOutcome = 'all') {
    return this.sampleIndex('transaction', outcome);
  }

  sampleIndex(tier: SampleKind, outcome: 'all' | SampleOutcome = 'all') {
    return this.collectIndex(tier, outcome);
  }

  /** Keep scenarios selectable when changing tiers. Observed seconds follow the tier irrespective of outcome
   * and hold only seconds still kept one by one. The span covers the whole run, folded seconds included. */
  scopeIndex(tier: SampleKind, outcome: 'all' | SampleOutcome = 'all') {
    const seconds = new Set<number>(), span = {firstMs:Infinity, lastMs:-Infinity};
    const index = this.collectIndex(tier, outcome, {seconds,span});
    return {...index, observedSeconds: [...seconds].sort((a,b) => a-b),
      spanMs: span.lastMs < span.firstMs ? null : span.lastMs - span.firstMs,
      firstMs: span.lastMs < span.firstMs ? undefined : span.firstMs};
  }

  private collectIndex(tier: SampleKind, outcome: 'all' | SampleOutcome,
    scope?: {seconds:Set<number>; span:{firstMs:number; lastMs:number}}) {
    const scenarios = new Map<string,ScenarioLabels>();
    let latestMs: number | undefined;
    const horizon = this.foldedBeforeMs;
    function visit(id: string, ref: string | undefined, executor: string, kind: SampleKind, label: string,
      population: string, second: number, lastSecond?: number): void {
      if (!scope && kind !== tier) return;
      let scenario = scenarios.get(id);
      if (!scenario) {
        scenario = {scenarioRef:ref,executor,labels:new Set()};
        scenarios.set(id,scenario);
      } else if (scenario.executor !== executor) {
        scenario.multipleExecutors = true;
      }
      if (kind !== tier) return;
      if (scope) {
        scope.span.firstMs = Math.min(scope.span.firstMs,second);
        scope.span.lastMs = Math.max(scope.span.lastMs,lastSecond ?? second);
        if (lastSecond === undefined && second >= horizon) scope.seconds.add(second);
      }
      latestMs = Math.max(latestMs ?? second,lastSecond ?? second);
      if (outcome === 'all' || population === outcome) scenario.labels.add(label);
    }
    for (const b of this.data.values()) visit(b.scenarioId,b.scenarioRef,b.executor,b.sampleKind,b.label,b.outcome,b.timestampMs,b.lastMs);
    for (const row of this.historical) {
      visit(row.scenario_id,row.scenario_ref,row.executor,row.sample_kind ?? 'transaction',row.label,row.outcome ?? 'all',row.timestamp*1000);
    }
    return {latestMs,scenarios};
  }
  addHistoricalRows(rows: readonly HistoricalKpiRow[], errors: readonly HistoricalErrorRow[] = []): void {
    const next=[...this.historical,...expandOutcomeRows(structuredClone(rows))]; summarizeKpiRows(next);
    for (const row of rows) this.noteSecond(row.sample_kind ?? 'transaction',row.timestamp*1000);
    this.historical=next;
    // push(...errors) overflows the stack on a long replay.
    for (const error of structuredClone(errors)) this.historicalErrors.push(error);
  }

  /** Export exact measured subsets; callers choose only dimensions requiring the sidecar. */
  untimedBuckets(): UntimedKpiRow[] {
    if (this.folded) throw new Error('Compacted results have no per-second rows');
    return [...this.data.values()].map(b => ({
      schema_version:1, source_kind:'kpi_timing_unavailable', timestamp:b.timestampMs/1000,
      scenario_id:b.scenarioId, scenario_ref:b.scenarioRef ?? b.scenarioId, executor:b.executor,
      label:b.label, sample_kind:b.sampleKind, step_label:b.stepLabel ?? '', outcome:b.outcome,
      count:b.count, timed_count:b.measured, known_failures:b.unclassifiedFailures,
      ...(b.measured ? {timed_sum_rt_ms:b.sum, timed_sumsq_rt_ms:b.sumsq, timed_min_rt_ms:b.min,
        timed_max_rt_ms:b.max, timed_rt_hist:Object.fromEntries(b.hist)} : {}),
    }));
  }

  /** Restore validated populations as buckets, retaining measured subsets and unclassified failures. */
  addUntimedRows(rows: readonly UntimedKpiRow[]): void {
    const dimension = (row: UntimedKpiRow) => JSON.stringify([row.timestamp,row.scenario_id,row.scenario_ref,row.executor,row.sample_kind,row.step_label]);
    const named = new Set(rows.filter(row => row.label !== 'COMBINED').map(dimension));
    for (const row of rows) {
      const identity = {timestampMs:row.timestamp*1000, scenarioId:row.scenario_id, scenarioRef:row.scenario_ref,
        executor:row.executor, label:row.label, sampleKind:row.sample_kind, stepLabel:row.step_label || undefined, outcome:row.outcome};
      this.noteSecond(identity.sampleKind,identity.timestampMs);
      const key = keyOf(identity);
      if (this.data.has(key)) throw new Error('Duplicate untimed result population');
      const bucket = blank(identity);
      bucket.count = row.count;
      bucket.measured = row.timed_count;
      bucket.rollupAlias = row.label === 'COMBINED' && named.has(dimension(row));
      bucket.unclassifiedFailures = row.known_failures;
      if (row.timed_count) {
        bucket.sum = row.timed_sum_rt_ms!;
        bucket.sumsq = row.timed_sumsq_rt_ms!;
        bucket.min = row.timed_min_rt_ms!;
        bucket.max = row.timed_max_rt_ms!;
        for (const [ms,n] of Object.entries(row.timed_rt_hist!)) bucket.hist.set(Number(ms),n);
      }
      this.data.set(key,bucket);
    }
  }
  /** A string label counts the observation under that label without copying it. */
  add(observation: SampleObservation, label?: string): void {
    if (!outcomes.includes(observation.outcome)) throw new TypeError('invalid outcome');
    this.ingest(observation, label);
  }
  addHistorical(observation: HistoricalObservation, label?: string): void {
    if (observation.outcome !== 'unclassified') throw new TypeError('invalid historical outcome');
    this.ingest(observation, label);
  }
  // A criterion population can count a legacy input in its denominator without creating a measurement.
  protected countUnmeasuredConnect(_observation: MeasuredObservation): boolean { return false; }
  private ingest(observation: MeasuredObservation, as?: string): void {
    const o = observation;
    // Array callbacks pass an index here, so only a string replaces the label.
    const label = typeof as === 'string' ? as : o.label;
    if (!Number.isSafeInteger(o.timestampMs) || o.timestampMs < 0) throw new RangeError('timestampMs must be a nonnegative integer');
    if (o.elapsedMs !== null && (!Number.isFinite(o.elapsedMs) || o.elapsedMs < 0)) throw new RangeError('elapsedMs must be nonnegative or null');
    if (!sampleKinds.includes(o.sampleKind)) throw new TypeError('invalid sampleKind');
    for (const value of [o.scenarioId, o.executor, label]) if (typeof value !== 'string' || value.length === 0) throw new TypeError('scenarioId, executor and label are required');
    if (o.scenarioRef !== undefined && typeof o.scenarioRef !== 'string') throw new TypeError('invalid scenarioRef');
    if (o.stepLabel !== undefined && typeof o.stepLabel !== 'string') throw new TypeError('invalid stepLabel');
    for (const value of [o.bytes, o.latencyMs, o.connectMs, o.concurrency]) if (value !== undefined && (!Number.isFinite(value) || value < 0)) throw new RangeError('native metrics must be nonnegative');
    if (o.responseCode !== undefined && typeof o.responseCode !== 'string') throw new TypeError('invalid responseCode');
    if (o.concurrency !== undefined && (typeof o.partitionId !== 'string' || !o.partitionId)) throw new TypeError('concurrency requires partitionId');
    if (o.error && (typeof o.error.code !== 'string' || typeof o.error.message !== 'string' || o.outcome === 'passed')) throw new TypeError('invalid error');
    const identity = { timestampMs: reportSecond(o) * 1000, scenarioId: o.scenarioId,
      scenarioRef: o.scenarioRef, executor: o.executor, label, sampleKind: o.sampleKind,
      stepLabel: o.stepLabel, outcome: o.outcome };
    const replay = o[replayGauge];
    if (replay && o.sampleKind === 'transaction') {
      this.replayConcurrency.add(identity.timestampMs, JSON.stringify([this.runnerId, replay.source]), label, replay.value);
    }
    this.noteSecond(identity.sampleKind,identity.timestampMs);
    this.newestMs = Math.max(this.newestMs,identity.timestampMs);
    // A minute of slack keeps the scan off the per-sample path. Replay holds every second.
    if (this.liveWindowMs && !this.replayPending && this.newestMs - this.liveWindowMs >= this.foldedBeforeMs + 60_000)
      this.compactBefore(this.newestMs - this.liveWindowMs);
    const key = keyOf(identity);
    let bucket = this.data.get(key);
    if (!bucket) { bucket = blank(identity); this.data.set(key, bucket); }
    bucket.count++;
    if (o.outcome === 'unclassified' && o.failureObserved) bucket.unclassifiedFailures++;
    if (o.elapsedMs !== null) {
      bucket.measured++; bucket.sum += o.elapsedMs; bucket.sumsq += o.elapsedMs ** 2;
      bucket.min = Math.min(bucket.min, o.elapsedMs); bucket.max = Math.max(bucket.max, o.elapsedMs);
      const ms = o.sampleKind === 'transaction' ? transactionHistogramBin(o.elapsedMs) : roundEven(o.elapsedMs); bucket.hist.set(ms, (bucket.hist.get(ms) ?? 0) + 1);
    }
    if (o.responseCode !== undefined) { bucket.codesCount++; bucket.codes.set(o.responseCode, (bucket.codes.get(o.responseCode) ?? 0) + 1); }
    if (o.bytes !== undefined) { bucket.bytesCount++; bucket.bytesSum += o.bytes; }
    if (o.latencyMs !== undefined) { bucket.latencyCount++; bucket.latencySum += o.latencyMs; }
    if (o.connectMs !== undefined) { bucket.connectCount++; bucket.connectSum += o.connectMs; }
    else if (this.countUnmeasuredConnect(o)) bucket.connectCount++;
    if (o.concurrency !== undefined && o.partitionId) {
      bucket.concurrencyCount++;
      const id = JSON.stringify([this.runnerId ?? null,o.partitionId]);
      updateGauge(bucket.gauges, id, {partition_id:o.partitionId, ...(this.runnerId && {runner_id:this.runnerId}),
        timestamp_ms:o.timestampMs, sequence:this.nextGaugeSequence(), value:o.concurrency});
    }
    if (o.error) {
      const errorKey = JSON.stringify([o.error.code, o.error.message]);
      const existing = bucket.errors.get(errorKey);
      if (existing) existing.count++;
      else bucket.errors.set(errorKey, { ...o.error, count: 1 });
    }
  }

  recordRunFailure(message: string): void {
    if (typeof message !== 'string' || !message) throw new TypeError('failure message required');
    this.failures.push(message);
  }

  merge(other: ResultAggregator): void {
    if (other === this) throw new TypeError('cannot merge an aggregator into itself');
    this.firstTransactionMs=Math.min(this.firstTransactionMs,other.firstTransactionMs);
    this.addHistoricalRows(other.historical,other.historicalErrors);
    for (const [key, source] of other.data) {
      let dest = this.data.get(key);
      if (!dest) { dest = blank(source); this.data.set(key, dest); }
      else if (source.lastMs !== undefined) {
        dest.timestampMs = Math.min(dest.timestampMs,source.timestampMs);
        dest.lastMs = Math.max(dest.lastMs!,source.lastMs);
      }
      accumulate(dest, source);
    }
    this.replayConcurrency.merge(other.replayConcurrency);
    this.failures.push(...other.failures);
  }

  /** Cumulative or one closed second for stock report and criterion consumers. */
  reportConcurrency(summary: ResultSummary, label = '', second?: number, fromMs = this.cumulativeStartMs, toMs?: number): number | null {
    return this.replayConcurrency.value(label, second, summary, fromMs, toMs);
  }

  /** Use the full half-open measurement window, including seconds with no matching samples. */
  snapshotWindow(filter: ResultFilter & {fromMs:number; toMs:number}): ResultSummary & {samplesPerSecond:number|null} {
    const {fromMs,toMs}=filter;
    if (!Number.isSafeInteger(fromMs) || !Number.isSafeInteger(toMs) || fromMs>=toMs)
      throw new RangeError('A positive window requires both start and end timestamps');
    const summary=this.snapshot(filter);
    return {...summary,samplesPerSecond:summary.selectionUnavailable ? null : summary.count/((toMs-fromMs)/1000)};
  }

  snapshot(filter: ResultFilter = {}): ResultSummary {
    if ((filter.sampleKind ?? 'transaction')==='transaction' && filter.fromMs===undefined && filter.toMs===undefined) {
      filter={...filter,fromMs:this.cumulativeStartMs};
    }
    for (const bound of [filter.fromMs, filter.toMs]) {
      if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0 || bound % 1000 !== 0)) throw new RangeError('window bounds must be nonnegative whole second timestamps');
    }
    if (filter.fromMs !== undefined && filter.toMs !== undefined && filter.fromMs > filter.toMs) throw new RangeError('invalid window');
    if (filter.outcome !== undefined && filter.outcome !== 'all' && !outcomes.includes(filter.outcome)) throw new TypeError('invalid outcome');
    if (filter.sampleKind !== undefined && !sampleKinds.includes(filter.sampleKind)) throw new TypeError('invalid sampleKind');
    let split = false;
    const matches = [...this.data.values()].filter(b =>
      b.sampleKind === (filter.sampleKind ?? 'transaction') &&
      (filter.scenarioId === undefined || b.scenarioId === filter.scenarioId) &&
      (filter.scenarioRef === undefined || b.scenarioRef === filter.scenarioRef) &&
      (filter.executor === undefined || b.executor === filter.executor) &&
      (filter.label === undefined ? !b.rollupAlias : b.label === filter.label || (filter.label === 'COMBINED' && b.rollupAlias === undefined)) &&
      (filter.stepLabel === undefined || (b.stepLabel ?? '') === filter.stepLabel) &&
      (b.lastMs === undefined || !(split ||= [filter.fromMs,filter.toMs].some(bound =>
        bound !== undefined && bound > b.timestampMs && bound <= b.lastMs!))) &&
      (filter.fromMs === undefined || b.timestampMs >= filter.fromMs) &&
      (filter.toMs === undefined || b.timestampMs < filter.toMs));
    const summary = this.summarizeScope(matches,this.historical,this.historicalErrors,filter);
    return split ? {...summarize([],this.failures),selectionUnavailable:true} : summary;
  }

  /** Summaries for many scopes in one pass: per time column, per scenario or per label.
   * Histograms merge inside each group, so every percentile is a measured one. */
  groups<K>(filter: ResultFilter, key: (scope: BucketScope) => K | undefined): Map<K, ResultSummary> {
    const kind = filter.sampleKind ?? 'transaction';
    const fromMs = filter.fromMs ?? (kind === 'transaction' && filter.toMs === undefined ? this.cumulativeStartMs : undefined);
    // As in snapshot(): a bound inside a folded total leaves its group unavailable.
    const splits = (scope: BucketScope) => scope.lastMs !== undefined && [fromMs,filter.toMs].some(bound =>
      bound !== undefined && bound > scope.timestampMs && bound <= scope.lastMs!);
    const inScope = (scope: BucketScope) => scope.sampleKind === kind &&
      (filter.scenarioId === undefined || scope.scenarioId === filter.scenarioId) &&
      (filter.label === undefined || scope.label === filter.label) &&
      (filter.stepLabel === undefined || (scope.stepLabel ?? '') === filter.stepLabel) &&
      (splits(scope) || (fromMs === undefined || scope.timestampMs >= fromMs) &&
      (filter.toMs === undefined || scope.timestampMs < filter.toMs));
    const found = new Map<K,{fresh:Bucket[]; rows:HistoricalKpiRow[]; errors:HistoricalErrorRow[]; split?:boolean}>();
    const group = (scope: BucketScope) => {
      const id = inScope(scope) ? key(scope) : undefined;
      if (id === undefined) return undefined;
      let entry = found.get(id);
      if (!entry) found.set(id, entry = {fresh:[],rows:[],errors:[]});
      if (splits(scope)) entry.split = true;
      return entry;
    };
    for (const bucket of this.data.values()) if (filter.label !== undefined || !bucket.rollupAlias) group(bucket)?.fresh.push(bucket);
    for (const row of this.historical) group(retainedScope(row))?.rows.push(row);
    for (const error of this.historicalErrors) group(retainedScope(error))?.errors.push(error);
    const scoped = {...filter, fromMs};
    return new Map([...found].map(([id, {fresh, rows, errors, split}]) => [id, split
      ? {...summarize([],this.failures),selectionUnavailable:true} : this.summarizeScope(fresh, rows, errors, scoped)]));
  }

  /** Errors grouped by scenario and row, with the second each group was last seen. */
  failureGroups(filter: ResultFilter): FailureGroup[] {
    const kind = filter.sampleKind ?? 'transaction';
    const outcome = filter.outcome && filter.outcome !== 'all' ? filter.outcome : undefined;
    const found = new Map<string,FailureGroup>();
    const add = (scope: BucketScope, code: string, message: string, count: number) => {
      if (scope.sampleKind !== kind || (filter.scenarioId !== undefined && scope.scenarioId !== filter.scenarioId) ||
          (filter.fromMs !== undefined && scope.timestampMs < filter.fromMs) ||
          (filter.toMs !== undefined && (scope.lastMs ?? scope.timestampMs) >= filter.toMs)) return;
      const seenMs = scope.lastMs ?? scope.timestampMs;
      const row = scope.stepLabel || scope.label;
      const id = JSON.stringify([scope.scenarioId,row,code,message]);
      const group = found.get(id);
      if (group) { group.count += count; group.lastMs = Math.max(group.lastMs, seenMs); }
      else found.set(id, {scenarioId:scope.scenarioId, scenarioRef:scope.scenarioRef, row, code, message, count, lastMs:seenMs});
    };
    for (const bucket of this.data.values()) if (!bucket.rollupAlias && (!outcome || bucket.outcome === outcome))
      for (const error of bucket.errors.values()) add(bucket, error.code, error.message, error.count);
    for (const e of independentErrors(this.historicalErrors)) {
      if (outcome === 'passed' || (outcome && (e.errorType === 'assertion') !== (outcome === 'failed_assertion'))) continue;
      add(retainedScope(e), e.responseCode, e.responseMessage, e.sample_count);
    }
    return [...found.values()].sort((a, b) => b.count - a.count || a.code.localeCompare(b.code));
  }

  private summarizeScope(matches: readonly Bucket[], rows: readonly HistoricalKpiRow[],
    errorsInScope: readonly HistoricalErrorRow[], filter: ResultFilter): ResultSummary {
    const requested=filter.outcome && filter.outcome!=='all' ? filter.outcome : undefined;
    // Reason about unknown members before removing them from the selected population.
    const unavailable=()=>({...summarize([],this.failures),selectionUnavailable:true});
    if (requested && matches.some(b=>b.outcome==='unclassified' && (requested!=='passed' || b.unclassifiedFailures!==b.count)))
      return unavailable();
    const fresh=summarize(requested ? matches.filter(b=>b.outcome===requested) : matches, this.failures);
    if (!rows.length && !errorsInScope.length) return fresh;
    const historical=summarizeKpiRows(rows,filter);
    if (historical.count===null) return unavailable();
    const n=historical.count, count=fresh.count+n;
    const sum=fresh.count===0?historical.sumRtMs:n===0?fresh.sumRtMs:fresh.sumRtMs!==null && historical.sumRtMs!==null?fresh.sumRtMs+historical.sumRtMs:null;
    const sumsq=fresh.count===0?historical.sumsqRtMs:n===0?fresh.sumsqRtMs:fresh.sumsqRtMs!==null && historical.sumsqRtMs!==null?fresh.sumsqRtMs+historical.sumsqRtMs:null;
    const min=fresh.count===0?historical.minRtMs:n===0?fresh.minRtMs:fresh.minRtMs!==null && historical.minRtMs!==null?Math.min(fresh.minRtMs,historical.minRtMs):null;
    const max=fresh.count===0?historical.maxRtMs:n===0?fresh.maxRtMs:fresh.maxRtMs!==null && historical.maxRtMs!==null?Math.max(fresh.maxRtMs,historical.maxRtMs):null;
    const hist=fresh.count===0?historical.rtHist:n===0?fresh.rtHist:fresh.rtHist && historical.rtHist?{...fresh.rtHist}:null;
    if (hist && fresh.count && n && historical.rtHist) for(const [key,value] of Object.entries(historical.rtHist)) hist[key]=(hist[key]??0)+value;
    const pct=(q:number)=>{if(!hist||!count)return null;let total=0;for(const [ms,weight] of Object.entries(hist).sort(([a],[b])=>Number(a)-Number(b))){total+=weight;if(total>=count*q)return Number(ms);}return null;};
    const totals={...fresh.outcomes};for(const kind of outcomes)totals[kind]+=historical.knownOutcomes[kind];
    const errorRows=filter.label === undefined ? independentErrors(errorsInScope) : errorsInScope;
    const selectedErrors=errorRows.filter(e =>
      (e.sample_kind ?? 'transaction') === (filter.sampleKind ?? 'transaction') &&
      (filter.stepLabel === undefined || (e.step_label ?? '') === filter.stepLabel) &&
      (filter.scenarioId === undefined || e.scenario_id === filter.scenarioId) &&
      (filter.scenarioRef === undefined || e.scenario_ref === filter.scenarioRef) &&
      (filter.executor === undefined || e.executor === filter.executor) &&
      (filter.label === undefined || e.label === filter.label) &&
      (filter.fromMs === undefined || e.timestamp*1000 >= filter.fromMs) &&
      (filter.toMs === undefined || e.timestamp*1000 < filter.toMs) &&
      (!requested || (requested === 'failed_assertion' && e.errorType === 'assertion') ||
       (requested === 'failed_error_code' && e.errorType === 'error')));
    const errors=[...fresh.errors];for(const e of selectedErrors){const found=errors.find(v=>v.code===e.responseCode&&v.message===e.responseMessage);if(found)found.count+=e.sample_count;else errors.push({code:e.responseCode,message:e.responseMessage,count:e.sample_count});}
    const {[latencySamples]:_partial, ...measuredFresh}=fresh;
    return {...measuredFresh,selectionUnavailable:false, count, outcomes:totals, knownFailures:fresh.knownFailures+historical.knownFailures,
      unclassified:count-totals.passed-totals.failed_error_code-totals.failed_assertion, unknownVerdicts:fresh.unknownVerdicts+historical.unknownVerdicts,
      sumRtMs:sum,sumsqRtMs:sumsq,minRtMs:min,maxRtMs:max,avgRtSeconds:sum!==null&&count?sum/count/1000:null,stddevRtMs:sum!==null&&sumsq!==null&&count?Math.sqrt(Math.max(0,sumsq/count-(sum/count)**2)):null,
      timingAvailable:sum!==null&&sumsq!==null,rtHist:hist,p95Ms:pct(.95),p99Ms:pct(.99),...combineNativeMetrics([fresh,historical]),errors};
  }


  /** Partition once at the dimensions used by the caller. Rollup aliases have already
   * been accounted for within each runner before populations are combined. */
  private populations(project: (scope: BucketScope) => string | undefined): Iterable<Population> {
    const groups = new Map<string,Population>();
    function group(scope: BucketScope): Population | undefined {
      const key = project(scope);
      if (key === undefined) return undefined;
      let found = groups.get(key);
      if (!found) {
        found = {scope,fresh:[],retained:[],errors:[]};
        groups.set(key,found);
      }
      return found;
    }
    for (const bucket of this.data.values()) if (!bucket.rollupAlias) group(bucket)?.fresh.push(bucket);
    for (const row of independentKpiRows(this.historical)) group(retainedScope(row))?.retained.push(row);
    for (const error of independentErrors(this.historicalErrors)) {
      const key = project(retainedScope(error));
      if (key !== undefined) groups.get(key)?.errors.push(error);
    }
    return groups.values();
  }

  buckets(options: { outcome?: 'all' } = {}): ResultBucket[] {
    if (this.folded) throw new Error('Compacted results have no per-second rows');
    const result:ResultBucket[] = [];
    const key = (b: BucketScope) => JSON.stringify([b.timestampMs,b.scenarioId,b.scenarioRef ?? null,b.executor,
      b.label,b.sampleKind,b.stepLabel || null]);
    for (const {scope,fresh,retained,errors} of this.populations(key)) {
      const {timestampMs,scenarioId,scenarioRef,executor,label,sampleKind,stepLabel} = scope;
      const identity = {timestampMs,scenarioId,scenarioRef,executor,label,sampleKind,stepLabel};
      // A retained group can contain blended-only history. Emit one independently
      // complete blended bucket for that scope, including any overlapping fresh work.
      if (options.outcome === 'all' || retained.length) {
        result.push({...identity,outcome:'all',...this.summarizeScope(fresh,retained,errors,{sampleKind})});
      } else {
        for (const outcome of outcomes) {
          const selected = fresh.filter(row => row.outcome === outcome);
          if (selected.length) result.push({...identity,outcome,...this.summarizeScope(selected,[],errors,{sampleKind,outcome})});
        }
      }
    }
    return result;
  }

  /** Report named transactions even when replay cannot classify a failure. */
  *transactionGroups(fromMs = 0) {
    for(const {scope,fresh,retained,errors} of this.populations(b=>
      b.timestampMs>=fromMs && b.sampleKind==='transaction' && b.label && b.label!=='COMBINED' ? b.label : undefined)){
      const summary=this.summarizeScope(fresh,retained,errors,{sampleKind:'transaction'});
      const assertions=new Map<string,number>();
      const add=(code:string,message:string,count:number)=>{
        const key=JSON.stringify([code,message]);
        assertions.set(key,(assertions.get(key)??0)+count);
      };
      for(const bucket of fresh)if(bucket.outcome==='failed_assertion')
        for(const e of bucket.errors.values())add(e.code,e.message,e.count);
      for(const e of errors)if(e.errorType==='assertion')add(e.responseCode,e.responseMessage,e.sample_count);
      yield {label:scope.label,summary,assertions};
    }
  }

  /** Failed-transaction diagnostics include the entire run, including ramp-up. */
  *failedTransactionGroups() {
    for (const {label,summary,assertions} of this.transactionGroups()) {
      if (summary.knownFailures) yield {label,errors:summary.errors,assertions};
    }
  }

  /** Influx and hosted interval formats identify a transaction by label and second. */
  reportingIntervals(allLabels=false): Interval[] {
    if (this.replayPending) return [];
    const result:Interval[] = [];
    // Folded seconds were published while current; a late sample must not replace one with a partial point.
    for (const {scope,fresh,retained,errors} of this.populations(b => b.sampleKind === 'transaction' && b.timestampMs >= this.foldedBeforeMs
      ? JSON.stringify([b.timestampMs,allLabels ? null : b.label]) : undefined)) {
      result.push({timestampMs:scope.timestampMs,label:allLabels ? '' : scope.label,
        ...this.summarizeScope(fresh,retained,errors,{sampleKind:'transaction'})});
    }
    return result;
  }

}
export interface HistoricalErrorRow { sample_kind?:SampleKind; step_label?:string; runner_id?:string; timestamp:number; scenario_id:string; scenario_ref?:string; executor:string; label:string; responseCode:string; responseMessage:string; errorType:'assertion'|'error'|'unknown'; sample_count:number; }

/** The tier a reader sees first: requests when a tool reports no transactions. */
export function measuredTier(aggregate: ResultAggregator, seconds = 1): SampleKind {
  const seen = (kind: SampleKind) => aggregate.scopeIndex(kind).observedSeconds.length;
  return !seen('transaction') && seen('request') >= seconds ? 'request' : 'transaction';
}
