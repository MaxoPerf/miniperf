import { validate as validateSchema } from './schemas/index.js';
/** Local finite-work admission. Work already assigned is never reassigned. */
export type ControlKind = 'concurrency' | 'pause' | 'resume' | 'stop' | 'throughput' | 'properties' | 'config-file';
export interface ControlCommand {
  runId: string; sessionId: string; revision: number; previousRevision: number; correlationId: string;
  kind: ControlKind; target?: number; selector?: { runnerId?: string; scenarioId?: string };
  deadlineMs?: number; mode?: 'graceful' | 'force'; unit?: string; value?: Record<string, unknown>;
}
export interface ControlReceipt {
  runId: string; sessionId: string; revision: number; correlationId: string;
  status: 'applied' | 'rejected' | 'timeout' | 'partial'; mechanism: 'cohort' | 'native' | 'unsupported';
  reason?: string; observed: CohortSnapshot;
}
export interface WorkerContext { workerId: string; state: Record<string, unknown>; signal: AbortSignal; properties: Readonly<Record<string, unknown>>; config: Readonly<Record<string, unknown>> }
export interface CohortOptions<T> {
  runId: string; sessionId: string; runnerId: string; scenarioId: string;
  cases?: readonly T[]; createWork?: (index: number) => T; execute(item: T, context: WorkerContext): Promise<void>;
  throughputUnit: string; initialRate?: number; maxWorkers?: number; initialRevision?: number;
  /** Idempotent resource teardown; retried until it succeeds before a worker is removed. */
  retire?: (context: WorkerContext) => Promise<void>;
  /** Persist before admission changes; callers must make this durable for managed sessions. */
  persistRevision?: (revision: number) => Promise<void>;
}
export interface CohortSnapshot {
  runId: string; sessionId: string; runnerId: string; scenarioId: string; revision: number;
  target: number; paused: boolean; stopped: boolean; complete: boolean; finishing: boolean;
  busy: number; draining: number; assigned: number; completed: number; failed: number; retirementFailures: number;
  throughputUnit: string; rate?: number; properties: Readonly<Record<string, unknown>>; config: Readonly<Record<string, unknown>>; workers: { id: string; busy: boolean; draining: boolean }[];
}
interface Worker { id: string; busy: boolean; draining: boolean; state: Record<string, unknown>; abort: AbortController }
/** Exact share in stable runner order. A zero share requests a graceful drain. */
export function exactRunnerTarget(total:number, selectedRunners:number, index:number):number {
  if(!Number.isSafeInteger(index)||index<0||index>=selectedRunners||
    !Number.isSafeInteger(total)||total<0||!Number.isSafeInteger(selectedRunners)||selectedRunners<1)
    throw Error('Invalid fleet allocation');
  return Math.floor(total/selectedRunners)+(index<total%selectedRunners?1:0);
}
/** Divide a fleet-wide target using upward rounding and a minimum share. */
export function runnerTarget(total: number, selectedRunners: number, minimum = 1): number {
  if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(selectedRunners) || selectedRunners < 1 || !Number.isSafeInteger(minimum) || minimum < 0) throw new Error('Invalid fleet target');
  return Math.max(minimum, Math.ceil(total / selectedRunners));
}
/** Summarize only receipts belonging to the same command and the selected runners. */
export function aggregateReceipts(selectedRunners: readonly string[], receipts: readonly ControlReceipt[]): {status: 'applied' | 'partial'; missing: string[]; receipts: readonly ControlReceipt[]} {
  if (!selectedRunners.length || new Set(selectedRunners).size !== selectedRunners.length) throw new Error('Selected runner IDs must be unique and nonempty');
  const first = receipts[0];
  if (receipts.some(receipt => !selectedRunners.includes(receipt.observed.runnerId) || receipt.runId !== first.runId || receipt.sessionId !== first.sessionId || receipt.revision !== first.revision || receipt.correlationId !== first.correlationId)) throw new Error('Receipt scope or command does not match');
  if (new Set(receipts.map(receipt => receipt.observed.runnerId)).size !== receipts.length) throw new Error('Duplicate runner receipt');
  const missing = selectedRunners.filter(id => !receipts.some(receipt => receipt.observed.runnerId === id));
  return {status: missing.length === 0 && receipts.every(receipt => receipt.status === 'applied') ? 'applied' : 'partial',missing,receipts};
}
export class CohortController<T> {
  private workers = new Map<string, Worker>();
  private readonly failureRecords: { caseIndex: number; workerId: string; error: unknown }[] = [];
  get failures(): readonly { caseIndex: number; workerId: string; error: unknown }[] { return this.failureRecords.slice(); }
  private listeners = new Set<() => void>();
  private commands = new Map<string, { fingerprint: string; promise: Promise<ControlReceipt> }>();
  private persistRevision?: (revision: number) => Promise<void>;
  private revision: number; private target = 0; private paused = false; private stopped = false; private forced = false;
  private started = false; private complete = false; private workComplete = false; private nextWorker = 0; private assigned = 0;
  private completed = 0; private failed = 0; private retirementFailures = 0; private rate?: number; private nextAdmission = 0; private admissionRevision = 0; private properties: Record<string, unknown> = {}; private config: Record<string, unknown> = {}; private transition: Promise<void> = Promise.resolve();
  private finish!: () => void; private readonly cases: readonly T[];
  readonly finished: Promise<void>;
  constructor(private readonly options: CohortOptions<T>) {
    if (!options.runId || !options.sessionId || !options.runnerId || !options.scenarioId || !options.throughputUnit) throw new Error('Run, session, scope and throughput unit are required');
    if (!Number.isSafeInteger(options.initialRevision ?? 0) || (options.initialRevision ?? 0) < 0 || !Number.isSafeInteger(options.maxWorkers ?? 1000) || (options.maxWorkers ?? 1000) < 1) throw new Error('Invalid revision or worker limit');
    if ((options.cases === undefined) === (options.createWork === undefined)) throw new Error('Provide exactly one of cases or createWork');
    if (options.initialRate !== undefined && (!Number.isFinite(options.initialRate) || options.initialRate <= 0)) throw new Error('Invalid initial throughput');
    this.rate = options.initialRate;
    this.revision = options.initialRevision ?? 0; this.persistRevision = options.persistRevision; this.cases = [...(options.cases ?? [])];
    this.finished = new Promise(resolve => { this.finish = resolve; });
  }
  /** Attach one authoritative store before admission; conflicting stores are rejected. */
  bindRevisionStore(revision: number, persist: (revision:number)=>Promise<void>): void {
    if (this.started || this.persistRevision || !Number.isSafeInteger(revision) || revision < 0 || (this.revision !== 0 && this.revision !== revision)) throw new Error('Cannot bind cohort revision store');
    this.revision = revision; this.persistRevision = persist;
  }
  start(target: number): void {
    if (this.started) throw new Error('Cohort already started');
    if (!Number.isSafeInteger(target) || target < 0 || target > (this.options.maxWorkers ?? 1000)) throw new Error('Invalid worker target');
    this.started = true; this.target = target;
    if (!this.options.createWork && !this.cases.length) { this.complete = true; this.finish(); return; }
    this.reconcile();
  }
  snapshot(): CohortSnapshot {
    const workers = [...this.workers.values()].map(({id,busy,draining}) => ({id,busy,draining}));
    return {runId:this.options.runId, sessionId:this.options.sessionId, runnerId:this.options.runnerId, scenarioId:this.options.scenarioId,
      revision:this.revision,target:this.target,paused:this.paused,stopped:this.stopped,complete:this.complete,finishing:this.workComplete && !this.complete,
      busy:workers.filter(w=>w.busy).length,draining:workers.filter(w=>w.draining).length,
      assigned:this.assigned,completed:this.completed,failed:this.failed,retirementFailures:this.retirementFailures,throughputUnit:this.options.throughputUnit,rate:this.rate,properties:structuredClone(this.properties),config:structuredClone(this.config),workers};
  }
  command(command: ControlCommand, signal?: AbortSignal): Promise<ControlReceipt> {
    if (command.runId !== this.options.runId || command.sessionId !== this.options.sessionId) return Promise.resolve(this.receipt(command, 'rejected', 'Run or session does not match'));
    const fingerprint = JSON.stringify([command.runId,command.sessionId,command.revision,command.previousRevision,command.correlationId,command.kind,command.target,command.selector?.runnerId,command.selector?.scenarioId,command.deadlineMs,command.mode,command.unit,command.value]);
    const existing = this.commands.get(command.correlationId);
    if (existing) return existing.fingerprint === fingerprint ? existing.promise : Promise.resolve(this.receipt(command, 'rejected', 'Correlation ID already used for a different command'));
    const promise = this.apply(command, signal);
    if (command.correlationId) {
      this.commands.set(command.correlationId,{fingerprint,promise});
      if (this.commands.size > 1024) this.commands.delete(this.commands.keys().next().value!);
    }
    return promise;
  }
  private receipt(command: ControlCommand, status: ControlReceipt['status'], reason?: string): ControlReceipt {
    return {runId:this.options.runId,sessionId:this.options.sessionId,revision:command.revision,correlationId:command.correlationId,status,mechanism:['concurrency','pause','resume','stop','throughput','properties','config-file'].includes(command.kind)?'cohort':'unsupported',reason,observed:this.snapshot()};
  }
  private async apply(command: ControlCommand, signal?: AbortSignal): Promise<ControlReceipt> {
    let release!: () => void;
    const previous = this.transition;
    this.transition = new Promise(resolve => { release = resolve; });
    await previous;
    try {
      if (signal?.aborted) return this.receipt(command,'rejected','Command cancelled before admission');
      if (!this.started || this.complete || this.workComplete) return this.receipt(command,'rejected','Session is not running');
      if (command.runId !== this.options.runId || command.sessionId !== this.options.sessionId) return this.receipt(command,'rejected','Run or session does not match');
      if (command.selector?.runnerId && command.selector.runnerId !== this.options.runnerId || command.selector?.scenarioId && command.selector.scenarioId !== this.options.scenarioId) return this.receipt(command,'rejected','Scope does not match this workforce');
      if (validateSchema('control-command','1.0.0',command).length) return this.receipt(command,'rejected','Control command does not match the published schema');
      if (!command.correlationId || !Number.isSafeInteger(command.revision) || command.revision !== this.revision + 1 || command.previousRevision !== this.revision) return this.receipt(command,'rejected','Revision or correlation ID is invalid or stale');
      if (!['concurrency','pause','resume','stop','throughput','properties','config-file'].includes(command.kind)) return this.receipt(command,'rejected',`Unsupported control ${command.kind}`);
      if (command.kind === 'concurrency' && (!Number.isSafeInteger(command.target) || command.target! < 0 || command.target! > (this.options.maxWorkers ?? 1000))) return this.receipt(command,'rejected','Invalid worker target');
      if (command.kind === 'throughput' && (!Number.isFinite(command.target) || command.target! <= 0 || command.unit !== this.options.throughputUnit)) return this.receipt(command,'rejected','Invalid rate or throughput unit');
      if (['properties','config-file'].includes(command.kind) && (!command.value || typeof command.value !== 'object' || Array.isArray(command.value))) return this.receipt(command,'rejected','Control value must be an object');
      try { if (command.value) structuredClone(command.value); } catch { return this.receipt(command,'rejected','Control value is not cloneable'); }
      if (command.deadlineMs !== undefined && (!Number.isFinite(command.deadlineMs) || command.deadlineMs < 0 || command.deadlineMs > 2147483647)) return this.receipt(command,'rejected','Invalid deadline');
      if (command.mode !== undefined && (command.kind !== 'stop' || !['force', 'graceful'].includes(command.mode))) return this.receipt(command,'rejected','Invalid stop mode');
      if (this.stopped && !(command.kind === 'stop' && command.mode === 'force' && !this.forced)) return this.receipt(command,'rejected','Session is stopping');
      try { await this.persistRevision?.(command.revision); } catch { return this.receipt(command,'rejected','Could not persist revision'); }
      this.revision = command.revision;
      if (command.kind === 'concurrency') this.target = command.target!;
      if (command.kind === 'throughput') { this.rate = command.target!; this.nextAdmission = performance.now(); }
      if (command.kind === 'properties') this.properties = structuredClone(command.value!);
      if (command.kind === 'config-file') this.config = structuredClone(command.value!);
      if (command.kind === 'pause') this.paused = true;
      if (command.kind === 'resume') this.paused = false;
      if (command.kind === 'stop') { this.stopped = true; this.target = 0; if (command.mode === 'force') this.forced = true; if (command.mode === 'force') for (const worker of this.workers.values()) worker.abort.abort(); }
      this.reconcile();
    } finally { release(); }
    const reached = () => {
      if (this.revision !== command.revision) return true;
      if (this.complete && command.kind !== 'stop') return true;
      const snap = this.snapshot();
      if (command.kind === 'concurrency') return snap.draining === 0 && snap.workers.length === command.target;
      if (command.kind === 'pause') return snap.busy === 0;
      if (['throughput','properties','config-file'].includes(command.kind)) return this.admissionRevision >= command.revision;
      if (command.kind === 'stop') return snap.workers.length === 0;
      return true;
    };
    const observed = await this.waitFor(reached, command.deadlineMs ?? 30000);
    if (this.revision !== command.revision) return this.receipt(command,'partial','Superseded by a newer revision');
    if (this.complete && command.kind === 'concurrency' && this.snapshot().workers.length !== command.target) return this.receipt(command,'partial','Work completed before target capacity was observed');
    return observed ? this.receipt(command,'applied') : this.receipt(command,'timeout','Requested effect was not observed before the deadline');
  }
  private waitFor(predicate: () => boolean, timeout: number): Promise<boolean> {
    if (predicate()) return Promise.resolve(true);
    return new Promise(resolve => {
      const listener = () => { if (predicate()) finish(true); };
      const timer = setTimeout(() => finish(false), timeout);
      const finish = (result: boolean) => { clearTimeout(timer); this.listeners.delete(listener); resolve(result); };
      this.listeners.add(listener);
    });
  }
  private changed(): void { for (const listener of this.listeners) listener(); }
  private reconcile(): void {
    const active = [...this.workers.values()].filter(w=>!w.draining);
    for (const worker of active.slice(this.target)) worker.draining = true;
    for (let count = Math.min(active.length,this.target); count < this.target && !this.stopped; count++) {
      const worker: Worker = {id:`${this.options.runnerId}:${this.options.scenarioId}:${++this.nextWorker}`,busy:false,draining:false,state:{},abort:new AbortController()};
      this.workers.set(worker.id,worker); void this.run(worker);
    }
    this.changed(); this.checkFinished();
  }
  private async run(worker: Worker): Promise<void> {
    while (!worker.draining && !this.stopped && !this.workComplete) {
      if (this.paused || (!this.options.createWork && this.assigned >= this.cases.length)) {
        await new Promise<void>(resolve => { const listener = () => { this.listeners.delete(listener); resolve(); }; this.listeners.add(listener); });
        continue;
      }
      const delay = this.rate ? Math.max(0, this.nextAdmission - performance.now()) : 0;
      if (delay > 0) { const rate = this.rate; await this.waitFor(() => this.paused || worker.draining || this.stopped || this.rate !== rate, delay); continue; }
      if (this.rate) this.nextAdmission = performance.now() + 1000 / this.rate;
      const caseIndex = this.assigned++; worker.busy = true; this.admissionRevision = this.revision; this.changed();
      try { const item = this.options.createWork ? this.options.createWork(caseIndex) : this.cases[caseIndex]; await this.options.execute(item,{workerId:worker.id,state:worker.state,signal:worker.abort.signal,properties:structuredClone(this.properties),config:structuredClone(this.config)}); }
      catch (error) { this.failed++; this.failureRecords.push({caseIndex,workerId:worker.id,error}); if (this.failureRecords.length > 1024) this.failureRecords.shift(); }
      finally { worker.busy = false; this.completed++; this.changed(); this.checkFinished(); }
      if (this.options.createWork && !this.rate) await new Promise<void>(resolve => setImmediate(resolve));
    }
    worker.draining = true; this.changed();
    if (this.options.retire) {
      while (true) {
        try { await this.options.retire({workerId:worker.id,state:worker.state,signal:worker.abort.signal,properties:structuredClone(this.properties),config:structuredClone(this.config)}); break; }
        catch { this.retirementFailures++; this.changed(); await new Promise<void>(resolve => setTimeout(resolve,100)); }
      }
    }
    this.workers.delete(worker.id); this.changed(); this.checkFinished();
  }
  private checkFinished(): void {
    if (!this.workComplete && ((!this.options.createWork && this.assigned === this.cases.length && this.completed === this.assigned) || (this.stopped && this.workers.size === 0))) {
      this.workComplete = true; this.changed();
    }
    if (this.workComplete && this.workers.size === 0 && !this.complete) { this.complete = true; this.changed(); this.finish(); }
  }
}
