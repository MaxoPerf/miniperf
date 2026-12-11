/** Canonical observations use epoch milliseconds and measured response time in milliseconds. */
export type SampleKind = 'transaction' | 'step' | 'request';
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
  error?: { code: string; message: string };
}
export interface ResultFilter {
  scenarioId?: string; scenarioRef?: string; executor?: string; label?: string;
  sampleKind?: SampleKind; stepLabel?: string; outcome?: SampleOutcome | 'all';
  /** Inclusive/exclusive UTC epoch bounds, aligned to whole seconds. */
  fromMs?: number; toMs?: number;
}
export interface ResultSummary {
  count: number;
  outcomes: Record<SampleOutcome, number>;
  sumRtMs: number | null; sumsqRtMs: number | null; minRtMs: number | null; maxRtMs: number | null;
  avgRtSeconds: number | null; stddevRtMs: number | null;
  rtHist: Record<string, number> | null; p95Ms: number | null; p99Ms: number | null;
  timingAvailable: boolean;
  errors: { code: string; message: string; count: number }[];
  runFailures: string[];
}
export interface ResultBucket extends ResultSummary {
  timestampMs: number; scenarioId: string; scenarioRef?: string; executor: string;
  label: string; sampleKind: SampleKind; stepLabel?: string; outcome: SampleOutcome | 'all';
}
interface Bucket {
  timestampMs: number; scenarioId: string; scenarioRef?: string; executor: string; label: string;
  sampleKind: SampleKind; stepLabel?: string; outcome: SampleOutcome;
  count: number; measured: number; sum: number; sumsq: number; min: number; max: number;
  hist: Map<number, number>; errors: Map<string, { code: string; message: string; count: number }>;
}
const outcomes: readonly SampleOutcome[] = ['passed', 'failed_error_code', 'failed_assertion'];
const kinds: readonly SampleKind[] = ['transaction', 'step', 'request'];
const keyOf = (b: Pick<Bucket, 'timestampMs' | 'scenarioId' | 'scenarioRef' | 'executor' | 'label' | 'sampleKind' | 'stepLabel' | 'outcome'>) =>
  JSON.stringify([b.timestampMs, b.scenarioId, b.scenarioRef ?? null, b.executor, b.label, b.sampleKind, b.stepLabel ?? null, b.outcome]);
// Python's reference producer rounds integer millisecond bins using ties-to-even.
function roundEven(value: number): number {
  const lower = Math.floor(value);
  return value - lower === 0.5 ? lower + (lower % 2) : Math.round(value);
}
function blank(source: Pick<Bucket, 'timestampMs' | 'scenarioId' | 'scenarioRef' | 'executor' | 'label' | 'sampleKind' | 'stepLabel' | 'outcome'>): Bucket {
  return { ...source, count: 0, measured: 0, sum: 0, sumsq: 0, min: Infinity, max: -Infinity, hist: new Map(), errors: new Map() };
}
function accumulate(target: Bucket, source: Bucket): void {
  target.count += source.count; target.measured += source.measured;
  target.sum += source.sum; target.sumsq += source.sumsq;
  target.min = Math.min(target.min, source.min); target.max = Math.max(target.max, source.max);
  for (const [ms, count] of source.hist) target.hist.set(ms, (target.hist.get(ms) ?? 0) + count);
  for (const [key, error] of source.errors) {
    const existing = target.errors.get(key);
    if (existing) existing.count += error.count;
    else target.errors.set(key, { ...error });
  }
}
function summarize(buckets: readonly Bucket[], failures: readonly string[]): ResultSummary {
  let count = 0, measured = 0, sum = 0, sumsq = 0, min = Infinity, max = -Infinity;
  const hist = new Map<number, number>();
  const groupedErrors = new Map<string, { code: string; message: string; count: number }>();
  const totals: Record<SampleOutcome, number> = { passed: 0, failed_error_code: 0, failed_assertion: 0 };
  for (const b of buckets) {
    count += b.count; measured += b.measured; sum += b.sum; sumsq += b.sumsq;
    min = Math.min(min, b.min); max = Math.max(max, b.max); totals[b.outcome] += b.count;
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
  return { count, outcomes: totals, timingAvailable: available,
    sumRtMs: available ? sum : null, sumsqRtMs: available ? sumsq : null,
    minRtMs: available ? min : null, maxRtMs: available ? max : null,
    avgRtSeconds: available ? sum / count / 1000 : null,
    stddevRtMs: available ? Math.sqrt(Math.max(0, sumsq / count - (sum / count) ** 2)) : null,
    rtHist: available ? Object.fromEntries(entries.map(([ms, n]) => [String(ms), n])) : null,
    p95Ms: percentile(0.95), p99Ms: percentile(0.99),
    errors: [...groupedErrors.values()].sort((a, b) => a.code.localeCompare(b.code) || a.message.localeCompare(b.message)),
    runFailures: [...failures] };
}

/** Keeps mergeable per-second populations. Never ingest both blended and outcome rows. */
export class ResultAggregator {
  private readonly data = new Map<string, Bucket>();
  private readonly failures: string[] = [];

  add(observation: SampleObservation): void {
    const o = observation;
    if (!Number.isSafeInteger(o.timestampMs) || o.timestampMs < 0) throw new RangeError('timestampMs must be a nonnegative integer');
    if (o.elapsedMs !== null && (!Number.isFinite(o.elapsedMs) || o.elapsedMs < 0)) throw new RangeError('elapsedMs must be nonnegative or null');
    if (!outcomes.includes(o.outcome)) throw new TypeError('invalid outcome');
    if (!kinds.includes(o.sampleKind)) throw new TypeError('invalid sampleKind');
    for (const value of [o.scenarioId, o.executor, o.label]) if (typeof value !== 'string' || value.length === 0) throw new TypeError('scenarioId, executor and label are required');
    if (o.scenarioRef !== undefined && typeof o.scenarioRef !== 'string') throw new TypeError('invalid scenarioRef');
    if (o.stepLabel !== undefined && typeof o.stepLabel !== 'string') throw new TypeError('invalid stepLabel');
    if (o.error && (typeof o.error.code !== 'string' || typeof o.error.message !== 'string' || o.outcome === 'passed')) throw new TypeError('invalid error');
    const identity = { timestampMs: Math.floor(o.timestampMs / 1000) * 1000, scenarioId: o.scenarioId,
      scenarioRef: o.scenarioRef, executor: o.executor, label: o.label, sampleKind: o.sampleKind,
      stepLabel: o.stepLabel, outcome: o.outcome };
    const key = keyOf(identity);
    let bucket = this.data.get(key);
    if (!bucket) { bucket = blank(identity); this.data.set(key, bucket); }
    bucket.count++;
    if (o.elapsedMs !== null) {
      bucket.measured++; bucket.sum += o.elapsedMs; bucket.sumsq += o.elapsedMs ** 2;
      bucket.min = Math.min(bucket.min, o.elapsedMs); bucket.max = Math.max(bucket.max, o.elapsedMs);
      const ms = roundEven(o.elapsedMs); bucket.hist.set(ms, (bucket.hist.get(ms) ?? 0) + 1);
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
    for (const [key, source] of other.data) {
      let dest = this.data.get(key);
      if (!dest) { dest = blank(source); this.data.set(key, dest); }
      accumulate(dest, source);
    }
    this.failures.push(...other.failures);
  }

  snapshot(filter: ResultFilter = {}): ResultSummary {
    for (const bound of [filter.fromMs, filter.toMs]) {
      if (bound !== undefined && (!Number.isSafeInteger(bound) || bound < 0 || bound % 1000 !== 0)) throw new RangeError('window bounds must be nonnegative whole second timestamps');
    }
    if (filter.fromMs !== undefined && filter.toMs !== undefined && filter.fromMs > filter.toMs) throw new RangeError('invalid window');
    if (filter.outcome !== undefined && filter.outcome !== 'all' && !outcomes.includes(filter.outcome)) throw new TypeError('invalid outcome');
    if (filter.sampleKind !== undefined && !kinds.includes(filter.sampleKind)) throw new TypeError('invalid sampleKind');
    const matches = [...this.data.values()].filter(b =>
      b.sampleKind === (filter.sampleKind ?? 'transaction') &&
      (filter.scenarioId === undefined || b.scenarioId === filter.scenarioId) &&
      (filter.scenarioRef === undefined || b.scenarioRef === filter.scenarioRef) &&
      (filter.executor === undefined || b.executor === filter.executor) &&
      (filter.label === undefined || b.label === filter.label) &&
      (filter.stepLabel === undefined || b.stepLabel === filter.stepLabel) &&
      (filter.outcome === undefined || filter.outcome === 'all' || b.outcome === filter.outcome) &&
      (filter.fromMs === undefined || b.timestampMs >= filter.fromMs) &&
      (filter.toMs === undefined || b.timestampMs < filter.toMs));
    return summarize(matches, this.failures);
  }

  buckets(options: { outcome?: 'all' } = {}): ResultBucket[] {
    const groups = new Map<string, Bucket[]>();
    for (const b of this.data.values()) {
      const key = options.outcome === 'all' ? keyOf({ ...b, outcome: 'passed' }) : keyOf(b);
      const list = groups.get(key) ?? []; list.push(b); groups.set(key, list);
    }
    return [...groups.values()].map(group => {
      const b = group[0]!;
      return { timestampMs: b.timestampMs, scenarioId: b.scenarioId, scenarioRef: b.scenarioRef,
        executor: b.executor, label: b.label, sampleKind: b.sampleKind, stepLabel: b.stepLabel,
        outcome: options.outcome === 'all' ? 'all' : b.outcome, ...summarize(group, this.failures) };
    });
  }
}
