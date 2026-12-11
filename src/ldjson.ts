import { isUntimedMarker, sidecarPath, type UntimedKpiRow } from './untimed.js';
import { transactionHistogramMedian, transactionRecordedValue, transactionReportedExtreme } from './hdr.js';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { ResultAggregator, type MeasuredObservation } from './results.js';

export interface ErrorDetail { responseCode?: string; responseMessage?: string }
export interface LdjsonOptions { allowUntimed?: boolean; onClosedSecond?: (timestampMs: number) => void; directory: string; maxBufferedSamples?: number; flushIntervalMs?: number; allowedLatenessMs?: number }
type ErrorBucket = { timestamp: number; scenario_id: string; scenario_ref: string; executor: string; label: string; responseCode: string; responseMessage: string; errorType: 'assertion' | 'error'; sample_count: number };
interface Bucket { aggregate: ResultAggregator; errors: Map<string, ErrorBucket>; samples: number }

async function reserve(directory: string, prefix: string): Promise<{path: string; handle: FileHandle}> {
  for (let n = 0; ; n++) {
    const path = join(directory, `${prefix}.${n ? `${n}.` : ''}ldjson`);
    try { return {path, handle: await open(path, 'wx', 0o600)}; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}
export function redactResultText(text: string): string {
  return text.replace(/https?:\/\/[^\s"'<>]+/gi, value => {
    try { const url = new URL(value); if (url.username || url.password) { url.username = 'redacted'; url.password = ''; } if (url.pathname !== '/') url.pathname = '/********'; for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '********'); url.hash = ''; return url.toString(); }
    catch { return '[redacted URL]'; }
  }).replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\r\n]*/gi, '$1: ********')
    .replace(/\b([\w-]*(?:password|passwd|secret|token|api[-_]?key|credential))\s*[:=]\s*([^\s,;]+)/gi, '$1: ********');
}

/** An append-only, bounded writer. Await every operation to propagate backpressure. */
export class LdjsonWriter {
  readonly kpiPath: string;
  readonly errorPath: string;
  private readonly kpi: FileHandle;
  private readonly error: FileHandle;
  private readonly max: number;
  private allowUntimed = true;
  private untimed?: FileHandle;
  private onClosedSecond?: (timestampMs: number) => void;
  private readonly pending = new Map<number, Bucket>();
  private buffered = 0;
  private watermark = -Infinity;
  private closing = false;
  private failure: unknown;
  private chain: Promise<void> = Promise.resolve();
  private finalPromise?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private constructor(kpi: {path:string; handle:FileHandle}, error: {path:string; handle:FileHandle}, max: number) {
    this.kpiPath = kpi.path; this.errorPath = error.path; this.kpi = kpi.handle; this.error = error.handle; this.max = max;
  }
  static async create(options: LdjsonOptions): Promise<LdjsonWriter> {
    const max = options.maxBufferedSamples ?? 100000;
    if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('maxBufferedSamples must be positive');
    const interval = options.flushIntervalMs ?? 1000, lateness = options.allowedLatenessMs ?? 2000;
    if (!Number.isSafeInteger(interval) || interval < 0 || !Number.isSafeInteger(lateness) || lateness < 0) throw new RangeError('Flush interval and lateness must be nonnegative integer milliseconds');
    const kpi = await reserve(options.directory, 'maxoperf-kpis');
    try {
      const writer = new LdjsonWriter(kpi, await reserve(options.directory, 'maxoperf-errors'), max);
      writer.onClosedSecond = options.onClosedSecond;
      writer.allowUntimed = options.allowUntimed !== false;
      if (interval) {
        writer.timer = setInterval(() => {
          if (!writer.closing && writer.pending.size) {
            const before = Math.floor((Date.now() - lateness) / 1000) * 1000;
            if (before >= writer.watermark) void writer.flushBefore(before).catch(() => {});
          }
        }, interval);
        writer.timer.unref();
      }
      return writer;
    }
    catch (error) { await kpi.handle.close(); throw error; }
  }
  private enqueue(op: () => void | Promise<void>): Promise<void> {
    if (this.closing) return Promise.reject(new Error('Writer is closed'));
    const task = this.chain.then(async () => { if (this.failure) throw this.failure; await op(); });
    this.chain = task.catch(error => { this.failure ??= error; });
    return task;
  }
  add(observation: MeasuredObservation, detail?: ErrorDetail): Promise<void> {
    return this.enqueue(() => {
      if (!observation.scenarioRef) throw new Error('scenarioRef is required for result output');
      if (!observation.label || observation.label === 'COMBINED') throw new Error('A nonempty non-reserved sample label is required');
      if (observation.elapsedMs == null && !this.allowUntimed) throw new Error('Managed v1 output does not support untimed observations');
      const second = Math.floor(observation.timestampMs / 1000);
      if (second * 1000 < this.watermark) throw new Error('Sample arrived before flushed watermark');
      if (this.buffered >= this.max) throw new Error('LDJSON buffer capacity exceeded; flush before adding more samples');
      let bucket = this.pending.get(second);
      if (!bucket) { bucket = {aggregate: new ResultAggregator(), errors:new Map(), samples:0}; this.pending.set(second, bucket); }
      for (const label of [observation.label,'COMBINED']) {
        if (observation.outcome==='unclassified') bucket.aggregate.addHistorical({...observation,label});
        else bucket.aggregate.add({...observation,label});
      }
      const errorDetail = detail ?? (observation.error && {responseCode: observation.error.code, responseMessage: observation.error.message});
      if (errorDetail && observation.outcome !== 'passed' && observation.outcome !== 'unclassified') for (const label of [observation.label, 'COMBINED']) {
        const e: ErrorBucket = {timestamp:second, scenario_id:observation.scenarioId, scenario_ref:observation.scenarioRef, executor:observation.executor, label, responseCode:redactResultText(errorDetail.responseCode ?? ''), responseMessage:redactResultText(errorDetail.responseMessage ?? ''), errorType:observation.outcome === 'failed_assertion' ? 'assertion' : 'error', sample_count:1};
        const key = JSON.stringify([e.scenario_id,e.scenario_ref,e.executor,e.label,e.responseCode,e.responseMessage,e.errorType]);
        const existing = bucket.errors.get(key); if (existing) existing.sample_count++; else bucket.errors.set(key,e);
      }
      bucket.samples++; this.buffered++;
    });
  }
  flushBefore(timestampMs: number): Promise<void> {
    return this.enqueue(async () => {
      if (!Number.isFinite(timestampMs) || timestampMs % 1000 !== 0 || timestampMs < this.watermark) throw new Error('Flush watermark must be a nondecreasing whole second in milliseconds');
      await this.flushBuckets(timestampMs); this.watermark = timestampMs;
    });
  }
  private async flushBuckets(before: number): Promise<void> {
    for (const [second, bucket] of [...this.pending].sort((a,b) => a[0]-b[0])) {
      if (second * 1000 >= before) continue;
      const blended=bucket.aggregate.buckets({outcome:'all'});
      const dimension=(r:typeof blended[number])=>JSON.stringify([r.scenarioId,r.scenarioRef,r.executor,r.label,r.sampleKind,r.stepLabel ?? '']);
      const missingTiming = blended.filter(row => !row.timingAvailable);
      const untimed = new Set(missingTiming.map(dimension));
      const incomplete = new Set(blended.filter(row => row.unclassified).map(dimension));
      const segmented = bucket.aggregate.buckets().filter(row => !incomplete.has(dimension(row)) && !untimed.has(dimension(row)));
      const rows = [...blended.filter(row => row.timingAvailable), ...segmented];
      if (untimed.size) {
        const sideRows = bucket.aggregate.untimedBuckets().filter(row => untimed.has(
          JSON.stringify([row.scenario_id,row.scenario_ref,row.executor,row.label,row.sample_kind,row.step_label])));
        await this.writeSidecar(sideRows);
      }
      const countOnly = missingTiming.map(row => ({
        schema_version:1, timestamp:second, scenario_id:row.scenarioId, scenario_ref:row.scenarioRef,
        executor:row.executor, source_kind:'kpi', label:row.label, sample_kind:row.sampleKind,
        step_label:row.stepLabel ?? '', outcome:'all', throughput:row.count, timing_unavailable:true,
        ...(row.unknownVerdicts ? {} : {succ:row.outcomes.passed,fail:row.knownFailures}),
      }));
      const kpiLines = [...countOnly, ...rows.map(row => {
        if (!row.rtHist || row.minRtMs === null || row.maxRtMs === null || row.avgRtSeconds === null || row.stddevRtMs === null) throw new Error('Missing segmented response-time histogram');
        // Transaction wire moments use histogram equivalents; sidecar tiers retain measured moments.
        const transaction=row.sampleKind==='transaction';
        const bins=Object.entries(row.rtHist).map(([v,n])=>[Number(v),n] as const);
        const sumsq=transaction ? bins.reduce((sum,[v,n])=>sum+v*v*n,0) : row.sumsqRtMs;
        const meanMs=row.avgRtSeconds*1000;
        const stdev=transaction ? Math.sqrt(bins.reduce((sum,[v,n])=>sum+(transactionHistogramMedian(v)-meanMs)**2*n,0)/row.count)/1000 : row.stddevRtMs/1000;
        const base = {schema_version:1, timestamp:second, scenario_id:row.scenarioId, scenario_ref:row.scenarioRef, executor:row.executor, source_kind:'kpi', label:row.label, sample_kind:row.sampleKind, step_label:row.stepLabel ?? '', outcome:row.outcome, count:row.count, sum_rt_ms:row.sumRtMs, sumsq_rt_ms:sumsq, min_rt_ms:transaction ? (transactionRecordedValue(row.minRtMs)>1000 && transactionRecordedValue(row.maxRtMs)<=2000 ? 0 : transactionReportedExtreme(row.minRtMs)) : row.minRtMs, max_rt_ms:transaction ? transactionReportedExtreme(row.maxRtMs) : row.maxRtMs, rt_hist:row.rtHist};
        return row.outcome === 'all' ? {...base, throughput:row.count, ...(row.unknownVerdicts ? {} : {succ:row.outcomes.passed, fail:row.knownFailures}), avg_rt:row.avgRtSeconds, stdev_rt:stdev, elapsed:row.avgRtSeconds * 1000} : base;
      })];
      const errorLines = [...bucket.errors.values()].map(item => ({schema_version:1, source_kind:'error', aggregation:'1s', ...item, success:false, throughput:item.sample_count, fail:item.sample_count, elapsed:0, avg_rt:0}));
      if (kpiLines.length) await this.kpi.writeFile(kpiLines.map(row => JSON.stringify(row)).join('\n') + '\n');
      if (errorLines.length) await this.error.writeFile(errorLines.map(row => JSON.stringify(row)).join('\n') + '\n');
      this.pending.delete(second); this.buffered -= bucket.samples;
      this.onClosedSecond?.(second * 1000);
    }
  }
  private async writeSidecar(rows: readonly UntimedKpiRow[]): Promise<void> {
    if (!rows.length) return;
    if (!this.allowUntimed) throw new Error('Managed v1 output does not support untimed observations');
    this.untimed ??= await open(sidecarPath(this.kpiPath), 'wx', 0o600);
    await this.untimed.writeFile(rows.map(row => JSON.stringify(row)).join('\n')+'\n');
  }
  addReplayRows(kpis:readonly Record<string,unknown>[], errors:readonly Record<string,unknown>[], untimed:readonly UntimedKpiRow[] = []): Promise<void> {
    return this.enqueue(async () => {
      if (kpis.some(isUntimedMarker) && !untimed.length) throw new Error('Untimed sidecar required for timing-unavailable KPI counts');
      await this.writeSidecar(untimed);
      if(kpis.length)await this.kpi.writeFile(kpis.map(row=>JSON.stringify(row)).join('\n')+'\n');
      if(errors.length)await this.error.writeFile(errors.map(row=>JSON.stringify({...row,responseCode:redactResultText(String(row.responseCode??'')),responseMessage:redactResultText(String(row.responseMessage??''))})).join('\n')+'\n');
    });
  }
  finalize(): Promise<void> {
    if (this.finalPromise) return this.finalPromise;
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    this.finalPromise = (async () => {
      await this.chain;
      try { if (this.failure) throw this.failure; await this.flushBuckets(Infinity); }
      finally { await Promise.all([this.kpi.close(), this.error.close(), ...(this.untimed ? [this.untimed.close()] : [])]); }
    })();
    return this.finalPromise;
  }
}
