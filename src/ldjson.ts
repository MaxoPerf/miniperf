import {createHash} from 'node:crypto';
import type {StreamHashes} from './schemas/run-verdict.js';
import {platformResults, redact} from './result-profile.js';
import {reportSecond} from './executors/jtl-consolidation.js';
import {wireNativeMetrics} from './kpi-native-metrics.js';
import {combineOutput, type OutputRows} from './mixed-output.js';
import { materializeOutcomeRows } from './outcome-segments.js';
import { ResultWatermarks, resultPartition, type ResultSource } from './result-watermarks.js';
import { isUntimedMarker, sidecarPath, type UntimedKpiRow } from './untimed.js';
import { transactionHistogramMedian, transactionRecordedValue, transactionReportedExtreme } from './hdr.js';
import { open, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { ResultAggregator, type MeasuredObservation, type SampleKind } from './results.js';
import {reasonPhrase} from './error-identity.js';

export interface ErrorDetail { responseCode?: string; responseMessage?: string }
export interface LdjsonOptions {
  directory: string;
  runnerId?: string;
  sources?: readonly ResultSource[];
  allowUntimed?: boolean;
  kpiFormat?: 'saved' | 'managed-v1';
  onClosedSecond?: (timestampMs: number) => void;
  maxBufferedSamples?: number;
  flushIntervalMs?: number;
  allowedLatenessMs?: number;
}
type ErrorBucket = { sample_kind?:SampleKind; step_label?:string; timestamp: number; scenario_id: string; scenario_ref: string; executor: string; label: string; responseCode: string; responseMessage: string; errorType: 'assertion' | 'error'; sample_count: number };
/** Buffered and held replay seconds share this key. The number comes first, so it cannot run into the partition. */
const secondKey = (partition: string, second: number) => `${second} ${partition}`;
/** Callers may ignore a failed add, because finalize reports the same error. */
const rejected = (error: unknown): Promise<never> => {
  const result = Promise.reject(error);
  result.catch(() => {});
  return result;
};
const part = (value: string | undefined) => typeof value === 'string' ? `${value.length}:${value}` : '-';
interface Bucket { combinedSources:Map<string,boolean>; aggregate: ResultAggregator; errors: Map<string, ErrorBucket>; samples: number }

async function reserve(directory: string, prefix: string): Promise<{path: string; handle: FileHandle}> {
  for (let n = 0; ; n++) {
    const path = join(directory, `${prefix}.${n ? `${n}.` : ''}ldjson`);
    try { return {path, handle: await open(path, 'wx', 0o600)}; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}
export function redactResultText(text: string): string {
  return redact(text).replace(/https?:\/\/[^\s"'<>]+/gi, value => {
    try { const url = new URL(value); if (!url.username && !url.password && url.pathname === '/' && !url.search && !url.hash) return value; // nothing to redact: keep the author's spelling and ${templates}
      if (url.username || url.password) { url.username = 'redacted'; url.password = ''; } if (url.pathname !== '/' && !platformResults()) url.pathname = '/********'; for (const key of [...url.searchParams.keys()]) url.searchParams.set(key, '********'); url.hash = ''; return url.toString(); }
    catch { return '[redacted URL]'; }
  }).replace(/\b(authorization|proxy-authorization|cookie|set-cookie|x-api-key)\s*[:=]\s*[^\r\n]*/gi, '$1: ********')
    .replace(/\b([\w-]*(?:password|passwd|secret|token|api[-_]?key|credential))\s*[:=]\s*([^\s,;]+)/gi, '$1: ********');
}

// The shared error signature reads "key=<marker>" as a secret pair and rewrites it into text that a
// receiver redacts again. A colon keeps the grouping key stable.
const redactedPair = /\b([\w.-]*(?:password|passwd|secret|token|api[_-]?key|authorization|access[_-]?key|client[_-]?secret|session|cookie)[\w.-]*)=(\[REDACTED\]|\*{8})/gi;
/** Error messages of result rows and captured exchanges must group identically. */
export function redactErrorMessage(text: string): string {
  return redactResultText(text).replace(redactedPair, '$1: $2');
}

/** Apply the same result-text policy to opaque code keys as the error stream. */
export function redactResultCodes(row:Record<string,unknown>):Record<string,unknown> {
  const values = row.response_code_counts as Record<string,number> | undefined;
  let protectedRow = row;
  if (values && Object.keys(values).some(code => redactResultText(code) !== code)) {
    const safe = new Map<string,number>();
    for (const [code,n] of Object.entries(values)) {
      const key = redactResultText(code);
      safe.set(key,(safe.get(key) ?? 0) + n);
    }
    protectedRow = {...row,response_code_counts:Object.fromEntries(safe)};
  }
  if (Array.isArray(row.outcome_segments))
    protectedRow = {...protectedRow,outcome_segments:row.outcome_segments.map(redactResultCodes)};
  return protectedRow;
}

/** An append-only, bounded writer. Await every operation to propagate backpressure. */
export class LdjsonWriter {
  private readonly hashes = {kpi:createHash('sha256'),error:createHash('sha256'),untimed:createHash('sha256')};
  streamHashes(): StreamHashes {
    return {kpi:this.hashes.kpi.copy().digest('hex'), error:this.hashes.error.copy().digest('hex'),
      ...(this.untimed && {untimed:this.hashes.untimed.copy().digest('hex')})};
  }
  private async writeStream(key:keyof StreamHashes, file:FileHandle, rows:readonly unknown[]) {
    const bytes = Buffer.from(rows.map(row=>JSON.stringify(row)).join('\n')+'\n');
    await file.writeFile(bytes);
    this.hashes[key].update(bytes);
  }
  readonly kpiPath: string;
  readonly errorPath: string;
  private readonly kpi: FileHandle;
  private readonly error: FileHandle;
  private readonly max: number;
  /** A long import holds many seconds, and those do cost memory. */
  private get spillAt() { return Math.min(this.max, 100_000); }
  private runnerId?: string;
  private gaugeSequence = 0;
  private readonly replayScopes = new Map<string,number>();
  private allowUntimed = true;
  private managedKpis = false;
  private untimed?: FileHandle;
  private onClosedSecond?: (timestampMs: number) => void;
  private readonly pending = new Map<string, Bucket & {partition:string; second:number}>();
  private sources?: ResultWatermarks;
  private readonly sealed = new Map<string, number>();
  private readonly criteriaSeconds = new Set<number>();
  private criteriaBefore = -Infinity;
  private buffered = 0;
  private watermark = -Infinity;
  private lateness=2000;
  private closing = false;
  private failure: unknown;
  private chain: Promise<void> = Promise.resolve();
  private queued = 0;
  private finalPromise?: Promise<void>;
  private timer?: ReturnType<typeof setInterval>;
  private constructor(kpi: {path:string; handle:FileHandle}, error: {path:string; handle:FileHandle}, max: number) {
    this.kpiPath = kpi.path; this.errorPath = error.path; this.kpi = kpi.handle; this.error = error.handle; this.max = max;
  }
  static async create(options: LdjsonOptions): Promise<LdjsonWriter> {
    // Samples are kept as totals per second and label, so many samples cost no more memory than a few.
    const max = options.maxBufferedSamples ?? 100_000_000;
    if (!Number.isSafeInteger(max) || max < 1) throw new RangeError('maxBufferedSamples must be positive');
    const interval = options.flushIntervalMs ?? 1000, lateness = options.allowedLatenessMs ?? 2000;
    if (!Number.isSafeInteger(interval) || interval < 0 || !Number.isSafeInteger(lateness) || lateness < 0) throw new RangeError('Flush interval and lateness must be nonnegative integer milliseconds');
    const kpi = await reserve(options.directory, 'maxoperf-kpis');
    try {
      const writer = new LdjsonWriter(kpi, await reserve(options.directory, 'maxoperf-errors'), max);
      writer.runnerId = options.runnerId;
      writer.onClosedSecond = options.onClosedSecond;
      if (options.sources) writer.sources = new ResultWatermarks(options.sources);
      writer.lateness=lateness;
      writer.managedKpis = options.kpiFormat === 'managed-v1';
      writer.allowUntimed = options.allowUntimed !== false && !writer.managedKpis;
      if (interval) {
        writer.timer = setInterval(() => {
          if (!writer.closing && (writer.pending.size || writer.criteriaSeconds.size)) {
            if (writer.sources) {
              const sources = writer.sources;
              void writer.enqueue(() => {
                const now = performance.now();
                return writer.flushBuckets(sources.globalCutoff(now, lateness), key => sources.cutoff(key, now, lateness));
              }).catch(() => {});
            } else {
              const before = Math.floor((Date.now() - lateness) / 1000) * 1000;
              if (before >= writer.watermark) void writer.flushBefore(before).catch(() => {});
            }
          }
        }, interval);
        writer.timer.unref();
      }
      return writer;
    }
    catch (error) { await kpi.handle.close(); throw error; }
  }
  private enqueue<T>(op: () => T | Promise<T>): Promise<T> {
    if (this.closing) return Promise.reject(new Error('Writer is closed'));
    this.queued++;
    const task = this.chain.then(async () => { if (this.failure) throw this.failure; return op(); });
    this.chain = task.then(() => { this.queued--; }, error => { this.queued--; this.failure ??= error; });
    return task;
  }
  completeSource(index: number): void { this.sources?.complete(index); }

  advanceSource(index:number, before:number):Promise<void> {
    return this.enqueue(async()=>{
      if(!this.sources || !this.sources.advance(index,before)) return;
      const now=performance.now();
      await this.flushBuckets(this.sources.globalCutoff(now,this.lateness),key=>this.sources!.cutoff(key,now,this.lateness));
    });
  }

  private observeSecond(time: number): void {
    if (!this.onClosedSecond || this.criteriaSeconds.has(time)) return;
    if (this.criteriaSeconds.size >= this.max) throw new Error('Pending criteria seconds exceed LDJSON buffer capacity');
    this.criteriaSeconds.add(time);
  }

  // An import arrives much faster than the flush timer. Write older seconds to disk instead
  // of failing once the buffer fills: up to 60 s behind the newest sample stay open for late
  // rows, fewer when those alone fill the buffer.
  private spilled = 0;
  private async spill(newest: number): Promise<void> {
    let before = newest - 60, held = this.buffered;
    for (const {second, samples} of [...this.pending.values()].sort((a,b) => a.second-b.second)) {
      if (held < this.spillAt || second >= newest) break;
      held -= samples;
      before = Math.max(before, second + 1);
    }
    const cutoff = before * 1000;
    if (cutoff <= this.spilled) return;
    await this.flushBuckets(cutoff);
    this.spilled = cutoff;
    if (!this.sources) this.watermark = Math.max(this.watermark, cutoff);
  }

  private validate(observation: MeasuredObservation): void {
    if (!observation.label) throw new Error('A nonempty sample label is required');
    if (observation.elapsedMs == null && !this.allowUntimed) throw new Error('Managed v1 output does not support untimed observations');
  }
  private mustSpill(observation: MeasuredObservation): boolean {
    return this.buffered >= this.spillAt && observation.executor === 'external-results-loader';
  }
  add(observation: MeasuredObservation, detail?: ErrorDetail): Promise<number> {
    if (this.closing) return Promise.reject(new Error('Writer is closed'));
    // With nothing queued or running, save the sample now. A spill has to wait for the disk.
    if (!this.queued) {
      if (this.failure) return rejected(this.failure);
      try {
        if (!this.mustSpill(observation)) return Promise.resolve(this.record(observation, detail));
      } catch (error) {
        this.failure ??= error;
        return rejected(error);
      }
    }
    return this.enqueue(async () => {
      this.validate(observation);
      if (this.mustSpill(observation)) await this.spill(reportSecond(observation));
      return this.record(observation, detail);
    });
  }
  private record(observation: MeasuredObservation, detail?: ErrorDetail): number {
    this.validate(observation);
    const partition = resultPartition(observation.executor, observation.scenarioId);
    const eventSecond = reportSecond(observation);
    if (observation.executor === 'external-results-loader' && eventSecond * 1000 < this.spilled)
      throw new Error('Imported sample is older than an already written second. Sort the file by timestamp');
    if (eventSecond * 1000 < this.watermark && !this.replayScopes.has(secondKey(partition,eventSecond)))
      throw new Error('Sample arrived before flushed watermark');
    const closed = Math.max(this.sealed.get(partition) ?? -Infinity, this.criteriaBefore);
    if (this.sources && eventSecond*1000 < closed) {
      // A live native reader may deliver older worker events after its own idle flush.
      observation = {...observation, timestampMs:closed + observation.timestampMs % 1000};
    }
    if (!observation.scenarioRef) throw new Error('scenarioRef is required for result output');
    const second = reportSecond(observation);
    // An imported second is one aggregate however many samples it holds, so it may pass the sample limit.
    if (this.buffered >= this.max && observation.executor !== 'external-results-loader') throw new Error('LDJSON buffer capacity exceeded; flush before adding more samples');
    const key = secondKey(partition, second);
    let bucket = this.pending.get(key);
    if (!bucket) { bucket = {partition, second, combinedSources:new Map(), aggregate:new ResultAggregator(this.runnerId, () => this.gaugeSequence), errors:new Map(), samples:0}; this.pending.set(key, bucket); }
    const literal = observation.label === 'COMBINED';
    const sourceKey=`${part(observation.scenarioId)}${part(observation.scenarioRef)}${part(observation.executor)}${part(observation.sampleKind)}${part(observation.stepLabel??'')}`;
    const prior=bucket.combinedSources.get(sourceKey);
    if (prior!==undefined && prior!==literal) throw Error('A literal COMBINED label overlaps a named rollup in this population');
    bucket.combinedSources.set(sourceKey,literal);
    const labels=literal ? ['COMBINED'] : [observation.label,'COMBINED'];
    this.sources?.observe(partition, observation.timestampMs, performance.now());
    this.observeSecond(second * 1000);
    if (observation.concurrency !== undefined) this.gaugeSequence++;
    for (const label of labels) {
      if (observation.outcome==='unclassified') bucket.aggregate.addHistorical(observation,label);
      else bucket.aggregate.add(observation,label);
    }
    const errorDetail = detail ?? (observation.error && {responseCode: observation.error.code, responseMessage: observation.error.message});
    if (errorDetail && observation.outcome !== 'passed' && (observation.outcome !== 'unclassified' || observation.failureObserved)) for (const label of labels) {
      const e: ErrorBucket = {timestamp:second, scenario_id:observation.scenarioId, scenario_ref:observation.scenarioRef, executor:observation.executor, label,
        ...((observation.sampleKind !== 'transaction' || observation.stepLabel) && {sample_kind:observation.sampleKind,step_label:observation.stepLabel ?? ''}),
        responseCode:redactResultText(errorDetail.responseCode ?? ''), responseMessage:redactErrorMessage(reasonPhrase(errorDetail.responseCode,errorDetail.responseMessage)), errorType:observation.outcome === 'failed_assertion' ? 'assertion' : 'error', sample_count:1};
      const key = JSON.stringify([e.scenario_id,e.scenario_ref,e.executor,e.label,e.sample_kind ?? 'transaction',e.step_label ?? '',e.responseCode,e.responseMessage,e.errorType]);
      const existing = bucket.errors.get(key); if (existing) existing.sample_count++; else bucket.errors.set(key,e);
    }
    bucket.samples++; this.buffered++;
    return observation.timestampMs;
  }
  holdReplaySecond(timestamp: number, executor: string, scenarioId: string): void {
    if (this.closing) throw Error('Writer is closed');
    const partition = resultPartition(executor,scenarioId);
    const key = secondKey(partition,timestamp);
    if (this.replayScopes.has(key)) return;
    if (timestamp*1000 < Math.max(this.watermark,this.criteriaBefore,this.sealed.get(partition) ?? -Infinity))
      throw Error('Cannot reconcile replay with a previously published second');
    this.observeSecond(timestamp * 1000);
    this.replayScopes.set(key,timestamp);
  }

  flushBefore(timestampMs: number): Promise<void> {
    return this.enqueue(async () => {
      if (!Number.isFinite(timestampMs) || timestampMs % 1000 !== 0 || timestampMs < this.watermark) throw new Error('Flush watermark must be a nondecreasing whole second in milliseconds');
      await this.flushBuckets(timestampMs); this.watermark = timestampMs;
    });
  }
  private async flushBuckets(before: number, partitionCutoff?: (key: string) => number): Promise<void> {
    for (const [key, bucket] of [...this.pending].sort((a,b) => a[1].second-b[1].second)) {
      const {second, partition} = bucket;
      if (second * 1000 >= (partitionCutoff ? partitionCutoff(partition) : before)) continue;
      if (this.replayScopes.has(key)) continue;
      await this.writeRows(this.serializeBucket(second,bucket));
      this.pending.delete(key); this.buffered -= bucket.samples;
      if (this.sources) this.sealed.set(partition, (second + 1) * 1000);
    }
    if (!this.criteriaSeconds.size) return;
    const heldSeconds=new Set(this.replayScopes.values());
    for (const time of [...this.criteriaSeconds].sort((a,b) => a-b)) {
      if (time >= before || heldSeconds.has(time/1000)) break;
      this.criteriaSeconds.delete(time);
      this.criteriaBefore = time + 1000;
      this.onClosedSecond?.(time);
    }
  }
  private serializeBucket(second:number,bucket:Bucket):OutputRows {
    const blended=bucket.aggregate.buckets({outcome:'all'});
    const dimension=(r:typeof blended[number])=>JSON.stringify([r.scenarioId,r.scenarioRef,r.executor,r.label,r.sampleKind,r.stepLabel ?? '']);
    const missingTiming = blended.filter(row => !row.timingAvailable);
    const untimed = new Set(missingTiming.map(dimension));
    const populations = new Map(blended.map(row=>[dimension(row),row]));
    const segmented = bucket.aggregate.buckets().filter(row => {
      const population = populations.get(dimension(row))!;
      // Saved reports can retain the known part of each failure class when all
      // verdicts are known. Managed v1 consumers require complete class totals.
      return population.timingAvailable && !population.unknownVerdicts &&
        (!this.managedKpis || row.outcome === 'passed' || !population.unclassified);
    });
    const rows = [...blended.filter(row => row.timingAvailable), ...segmented];
    const sideRows = untimed.size ? bucket.aggregate.untimedBuckets().filter(row => untimed.has(
        JSON.stringify([row.scenario_id,row.scenario_ref,row.executor,row.label,row.sample_kind,row.step_label]))) : [];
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
      const base = {...wireNativeMetrics(row,row.executor==='external-results-loader' ? second : undefined), elapsed:meanMs, schema_version:1, timestamp:second, scenario_id:row.scenarioId, scenario_ref:row.scenarioRef, executor:row.executor, source_kind:'kpi', label:row.label, sample_kind:row.sampleKind, step_label:row.stepLabel ?? '', outcome:row.outcome, count:row.count, sum_rt_ms:row.sumRtMs, sumsq_rt_ms:sumsq, min_rt_ms:transaction ? (transactionRecordedValue(row.minRtMs)>1000 && transactionRecordedValue(row.maxRtMs)<=2000 ? 0 : transactionReportedExtreme(row.minRtMs)) : row.minRtMs, max_rt_ms:transaction ? transactionReportedExtreme(row.maxRtMs) : row.maxRtMs, rt_hist:row.rtHist};
      return row.outcome === 'all' ? {...base, throughput:row.count, ...(row.unknownVerdicts ? {} : {succ:row.outcomes.passed, fail:row.knownFailures}), avg_rt:row.avgRtSeconds, stdev_rt:stdev} : base;
    })];
    const errorLines = [...bucket.errors.values()].map(item => ({schema_version:1, source_kind:'error', aggregation:'1s', ...item, success:false, throughput:item.sample_count, fail:item.sample_count, elapsed:0, avg_rt:0}));
    return {kpis:kpiLines,errors:errorLines,untimed:sideRows};
  }
  private async writeRows({kpis,errors,untimed}:OutputRows):Promise<void> {
    const output=materializeOutcomeRows(kpis,this.managedKpis);
    await this.writeSidecar(untimed);
    if (output.length) await this.writeStream('kpi',this.kpi,output.map(redactResultCodes));
    if (errors.length) await this.writeStream('error',this.error,errors);
  }
  private async writeSidecar(rows: readonly UntimedKpiRow[]): Promise<void> {
    if (!rows.length) return;
    if (!this.allowUntimed) throw new Error('Managed v1 output does not support untimed observations');
    this.untimed ??= await open(sidecarPath(this.kpiPath), 'wx', 0o600);
    await this.writeStream('untimed',this.untimed,rows);
  }
  addReplayRows(kpis:readonly Record<string,unknown>[], errors:readonly Record<string,unknown>[], untimed:readonly UntimedKpiRow[] = []): Promise<void> {
    return this.enqueue(async () => {
      if (kpis.some(isUntimedMarker) && !untimed.length) throw new Error('Untimed sidecar required for timing-unavailable KPI counts');
      for (const row of kpis) this.observeSecond(Number(row.timestamp) * 1000);
      const scopes=new Set([...kpis,...errors].map(row=>secondKey(
        resultPartition(String(row.executor),String(row.scenario_id)),Number(row.timestamp))));
      const fresh:OutputRows={kpis:[],errors:[],untimed:[]};
      for (const key of scopes) {
        const bucket=this.pending.get(key);
        if (!bucket) continue;
        const rows=this.serializeBucket(bucket.second,bucket);
        for (const row of rows.kpis) fresh.kpis.push(row);
        for (const row of rows.errors) fresh.errors.push(row);
        for (const row of rows.untimed) fresh.untimed.push(row);
        this.pending.delete(key);this.buffered-=bucket.samples;
      }
      const safeErrors=errors.map(row=>({...row,responseCode:redactResultText(String(row.responseCode??'')),responseMessage:redactErrorMessage(String(row.responseMessage??''))}));
      await this.writeRows(combineOutput(fresh,{kpis:[...kpis],errors:safeErrors,untimed:[...untimed]},this.runnerId,this.managedKpis));
      for (const key of scopes) this.replayScopes.delete(key);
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
