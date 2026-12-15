import { mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { inferVersion, validate as validateSchema } from '../schemas/index.js';
import { randomUUID } from 'node:crypto';
import type { NativeControlRegistration } from '@maxoperf/miniperf-sdk';
import type { CohortController, ControlCommand, ControlReceipt } from '../control.js';

interface Revision { runId: string; sessionId: string; revision: number }
/** An exclusive file lock plus atomic replacement; a leftover lock fails closed. */
export class FileRevisionStore {
  constructor(private readonly directory: string) {}
  private path(actor: string): string { return join(this.directory, `${Buffer.from(actor).toString('base64url')}.json`); }
  async read(actor: string): Promise<Revision | undefined> {
    try {
      const value: unknown = JSON.parse(await readFile(this.path(actor), 'utf8'));
      if (!value || typeof value !== 'object' || typeof (value as Revision).runId !== 'string' || typeof (value as Revision).sessionId !== 'string' || !Number.isSafeInteger((value as Revision).revision) || (value as Revision).revision < 0) throw new Error('Invalid persisted revision');
      return value as Revision;
    } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
  }
  async advance(actor: string, runId: string, sessionId: string, previous: number, revision: number): Promise<void> {
    if (!actor || !runId || !sessionId || !Number.isSafeInteger(previous) || previous < 0 || revision !== previous + 1) throw new Error('Invalid revision transition');
    await mkdir(this.directory,{recursive:true});
    const path = this.path(actor); const lock = `${path}.lock`; const temporary = `${path}.${randomUUID()}.tmp`;
    const handle = await open(lock,'wx',0o600);
    try {
      const current = await this.read(actor);
      if (current ? current.runId !== runId || current.sessionId !== sessionId || current.revision !== previous : previous !== 0) throw new Error('Persisted session or revision mismatch');
      const file = await open(temporary,'wx',0o600);
      try { await file.writeFile(JSON.stringify({runId,sessionId,revision})); await file.sync(); } finally { await file.close(); }
      await rename(temporary,path);
      const directory = await open(this.directory,'r'); try { await directory.sync(); } finally { await directory.close(); }
    } finally { await unlink(temporary).catch(() => {}); await handle.close(); await unlink(lock); }
  }
}
export interface NativeReceipt {
  runId: string; sessionId: string; revision: number; correlationId: string;
  status: 'applied' | 'rejected' | 'partial' | 'timeout'; mechanism: 'native' | 'unsupported';
  reason?: string; observed: Record<string, unknown>;
}
export type RegistryReceipt = ControlReceipt | NativeReceipt;
export interface ControlEvent { actorId: string; receipt: RegistryReceipt }
interface NativeActor { registrationId:string; kind: 'native'; scope: {runnerId:string; scenarioId:string}; registration: NativeControlRegistration; revision?: number; observed?: Record<string,unknown>; observedAt?:number; observationError?:string; epoch:number; snapshotSequence:number; snapshotPending?:Promise<unknown>; queue: Promise<void>; cache: Map<string,{fingerprint:string; promise:Promise<RegistryReceipt>}> }
interface CohortActor { registrationId:string; kind: 'cohort'; ready:boolean; capabilities: readonly string[]; controller: CohortController<unknown>; cache: Map<string,{fingerprint:string; promise:Promise<RegistryReceipt>}> }
type Actor = NativeActor | CohortActor;
export class ActiveControlRegistry {
  private actors = new Map<string, Actor>();
  private events: ControlEvent[] = [];
  private listeners = new Set<(event: ControlEvent) => void>();
  constructor(private readonly options: {runId:string; sessionId:string; store?:FileRevisionStore}) {
    if (!options.runId || !options.sessionId) throw new Error('Run and session are required');
  }
  get runId(){return this.options.runId;}
  registerNative(actorId:string, scope:{runnerId:string; scenarioId:string}, registration:NativeControlRegistration): void {
    if (!actorId || !scope.runnerId || !scope.scenarioId || this.actors.has(actorId) || !Array.isArray(registration.capabilities) || typeof registration.apply !== 'function' || validateSchema('native-control-registration',inferVersion('native-control-registration',registration),registration).length) throw new Error('Invalid or duplicate control actor');
    this.actors.set(actorId,{registrationId:randomUUID(),kind:'native',scope,registration,epoch:0,snapshotSequence:0,queue:Promise.resolve(),cache:new Map()});
  }
  registerCohort<T>(actorId:string, controller:CohortController<T>, capabilities:readonly string[] = ['concurrency','pause','resume','stop','properties','config-file','throughput']): void {
    if (!actorId || this.actors.has(actorId) || !Array.isArray(capabilities) || new Set(capabilities).size !== capabilities.length || capabilities.some(kind => !['concurrency','pause','resume','stop','properties','config-file','throughput'].includes(kind))) throw new Error('Invalid or duplicate control actor');
    const snapshot = controller.snapshot();
    if (snapshot.runId !== this.options.runId || snapshot.sessionId !== this.options.sessionId) throw new Error('Cohort run or session mismatch');
    this.actors.set(actorId,{registrationId:randomUUID(),kind:'cohort',ready:!this.options.store,capabilities:[...capabilities],controller:controller as CohortController<unknown>,cache:new Map()});
  }
  targets(): {actorId:string; registrationId:string; canRefreshObservation:boolean; runId:string; sessionId:string; runnerId:string; scenarioId:string; revision:number | undefined; capabilities:readonly {kind:string; unit?:string; direction?:'increase-only'}[]; observed?:Record<string,unknown>; observationError?:string}[] {
    return [...this.actors.entries()].map(([actorId,actor]) => {
      if (actor.kind === 'cohort') {
        const snapshot=actor.controller.snapshot();
        const capabilities = !actor.ready || snapshot.complete || snapshot.finishing ? [] : actor.capabilities.map(kind => kind === 'throughput' ? {kind,unit:snapshot.throughputUnit} : {kind});
        return {actorId,registrationId:actor.registrationId,canRefreshObservation:true,runId:snapshot.runId,sessionId:snapshot.sessionId,runnerId:snapshot.runnerId,scenarioId:snapshot.scenarioId,revision:actor.ready ? snapshot.revision : undefined,capabilities,observed:{...snapshot}};
      }
      const stale=actor.observedAt !== undefined && performance.now()-actor.observedAt>5000;
      return {actorId,registrationId:actor.registrationId,canRefreshObservation:!!actor.registration.snapshot,runId:this.options.runId,sessionId:this.options.sessionId,...actor.scope,revision:actor.revision,capabilities:actor.registration.capabilities.map(capability=>({...capability})),observed:stale?undefined:actor.observed,observationError:stale?'Native observation is stale':actor.observationError};
    });
  }
  async refreshRevisions(): Promise<void> {
    for (const [actorId,actor] of this.actors) if (actor.kind === 'cohort' && !actor.ready) {
      const value=await this.options.store!.read(actorId);
      if (value && (value.runId !== this.options.runId || value.sessionId !== this.options.sessionId)) throw new Error('Persisted session does not match');
      if (!actor.ready) {
        actor.controller.bindRevisionStore(value?.revision ?? 0, revision => this.options.store!.advance(actorId,this.options.runId,this.options.sessionId,revision-1,revision));
        actor.ready=true;
      }
    }
    for (const [actorId,actor] of this.actors) if (actor.kind === 'native' && actor.revision === undefined) {
      const value=await this.options.store?.read(actorId);
      if (value && (value.runId !== this.options.runId || value.sessionId !== this.options.sessionId)) throw new Error('Persisted session does not match');
      if (actor.revision === undefined) actor.revision=value?.revision ?? 0;
    }
  }
  /** Refresh actual native observations. Old, timed-out, or removed actor results cannot become current. */
  async refreshSnapshots(timeoutMs=1000):Promise<void> {
    if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000)throw new Error('Invalid snapshot timeout');
    await Promise.all([...this.actors.entries()].map(async ([id,actor])=>{
      if(actor.kind!=='native'||!actor.registration.snapshot)return;
      if(actor.snapshotPending){actor.observed=undefined;actor.observedAt=undefined;actor.observationError='Previous native snapshot is still running';return;}
      const epoch=actor.epoch, sequence=++actor.snapshotSequence, abort=new AbortController();let timer:ReturnType<typeof setTimeout>|undefined;
      try {
        const task=Promise.resolve().then(()=>actor.registration.snapshot!(abort.signal));actor.snapshotPending=task;
        void task.then(()=>{if(actor.snapshotPending===task)actor.snapshotPending=undefined;},()=>{if(actor.snapshotPending===task)actor.snapshotPending=undefined;});
        const value=await Promise.race([task,new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort();reject(new Error('Native snapshot timed out'));},timeoutMs);})]);
        if(!value||typeof value!=='object'||Array.isArray(value))throw new Error('Invalid native snapshot');
        if(this.actors.get(id)===actor && actor.epoch===epoch && actor.snapshotSequence===sequence){actor.observed={...value};actor.observedAt=performance.now();actor.observationError=undefined;}
      } catch(error) {
        if(this.actors.get(id)===actor && actor.epoch===epoch && actor.snapshotSequence===sequence){actor.observed=undefined;actor.observedAt=undefined;actor.observationError=error instanceof Error?error.message:String(error);}
      } finally {if(timer)clearTimeout(timer);abort.abort();}
    }));
  }
  unregister(actorId:string): void { this.actors.delete(actorId); }
  subscribe(listener:(event:ControlEvent)=>void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  history(actorId?:string): readonly ControlEvent[] { return this.events.filter(event => !actorId || event.actorId === actorId); }
  private record(actorId:string,receipt:RegistryReceipt): void {
    const event={actorId,receipt}; this.events.push(event); if (this.events.length > 1024) this.events.shift();
    for (const listener of this.listeners) { try { listener(event); } catch { /* presentation cannot break controls */ } }
  }
  command(actorId:string, command:ControlCommand, signal?:AbortSignal): Promise<RegistryReceipt> {
    const actor=this.actors.get(actorId);
    if (!actor) return Promise.resolve(this.reject(command,'Control actor is not active'));
    if (command.runId !== this.options.runId || command.sessionId !== this.options.sessionId) return Promise.resolve(this.reject(command,'Run or session does not match'));
    if (actor.kind === 'cohort' && !actor.ready) return Promise.resolve(this.reject(command,'Cohort revision is not initialized'));
    if (actor.kind === 'cohort' && !actor.capabilities.includes(command.kind)) return Promise.resolve(this.reject(command,'Unsupported cohort capability','unsupported'));
    const fingerprint=JSON.stringify(command); const prior=actor.cache.get(command.correlationId);
    if (prior) return prior.fingerprint === fingerprint ? prior.promise : Promise.resolve(this.reject(command,'Correlation ID already used'));
    if(actor.kind==='native')actor.epoch++;
    const promise=(actor.kind === 'cohort' ? actor.controller.command(command,signal) : this.nativeCommand(actorId,actor,command,signal)).then(receipt => { if(actor.kind==='native' && this.actors.get(actorId)===actor){actor.observed={...receipt.observed};actor.observedAt=performance.now();actor.observationError=undefined;} this.record(actorId,receipt); return receipt; });
    if (command.correlationId) { actor.cache.set(command.correlationId,{fingerprint,promise}); if (actor.cache.size>1024) actor.cache.delete(actor.cache.keys().next().value!); }
    return promise;
  }
  private reject(command:ControlCommand,reason:string,mechanism:'native'|'unsupported'='native'):NativeReceipt {
    return {runId:this.options.runId,sessionId:this.options.sessionId,revision:command.revision,correlationId:command.correlationId,status:'rejected',mechanism,reason,observed:{}};
  }
  private async nativeCommand(actorId:string, actor:NativeActor, command:ControlCommand, signal?:AbortSignal):Promise<RegistryReceipt> {
    let release!:()=>void; const previous=actor.queue; actor.queue=new Promise(resolve=>{release=resolve;}); await previous;
    try {
      if (signal?.aborted) return this.reject(command,'Command cancelled before admission');
      if (!command.correlationId || !Number.isSafeInteger(command.revision) || !Number.isSafeInteger(command.previousRevision)) return this.reject(command,'Invalid revision or correlation ID');
      if (command.selector?.runnerId && command.selector.runnerId!==actor.scope.runnerId || command.selector?.scenarioId && command.selector.scenarioId!==actor.scope.scenarioId) return this.reject(command,'Scope does not match');
      if (!actor.registration.capabilities.some(cap => cap.kind===command.kind && (cap.unit === undefined || cap.unit===command.unit))) return this.reject(command,'Unsupported native capability or unit','unsupported');
      if (command.deadlineMs !== undefined && (!Number.isFinite(command.deadlineMs) || command.deadlineMs<0 || command.deadlineMs>2147483647)) return this.reject(command,'Invalid deadline');
      if (actor.revision === undefined) {
        const persisted=await this.options.store?.read(actorId);
        if (persisted && (persisted.runId!==this.options.runId || persisted.sessionId!==this.options.sessionId)) return this.reject(command,'Persisted session does not match');
        actor.revision=persisted?.revision ?? 0;
      }
      if (command.previousRevision!==actor.revision || command.revision!==actor.revision+1) return this.reject(command,'Stale revision');
      try { await this.options.store?.advance(actorId,this.options.runId,this.options.sessionId,actor.revision,command.revision); }
      catch { return this.reject(command,'Could not persist revision'); }
      actor.revision=command.revision;
      const abort=new AbortController(); const externalAbort=()=>abort.abort(signal?.reason); signal?.addEventListener('abort',externalAbort,{once:true}); if(signal?.aborted) externalAbort(); let timer:ReturnType<typeof setTimeout> | undefined;
      let receipt:NativeReceipt;
      try {
        const result=await Promise.race([Promise.resolve().then(()=>actor.registration.apply(command,abort.signal)),new Promise<never>((_,reject)=>{timer=setTimeout(()=>{abort.abort(); reject(new Error('deadline exceeded'));},command.deadlineMs ?? 30000);})]);
        if (!result || !['applied','partial','rejected'].includes(result.status) || !result.observed || typeof result.observed !== 'object') throw new Error('Invalid native receipt');
        receipt={runId:command.runId,sessionId:command.sessionId,revision:command.revision,correlationId:command.correlationId,status:result.status,mechanism:'native',reason:result.reason,observed:result.observed};
      } catch (error) {
        receipt={runId:command.runId,sessionId:command.sessionId,revision:command.revision,correlationId:command.correlationId,status:abort.signal.aborted?'timeout':'partial',mechanism:'native',reason:error instanceof Error?error.message:String(error),observed:{}};
      } finally { if (timer) clearTimeout(timer); signal?.removeEventListener('abort',externalAbort); }
      return receipt;
    } finally { release(); }
  }
}
