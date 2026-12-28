import {exactTemplate} from './header-template.js';
import type {Journey} from './project.js';
import {addAbortListener} from 'node:events';
import {readFileSync, realpathSync, statSync} from 'node:fs';
import {isAbsolute, relative, resolve, sep} from 'node:path';
import {durationMs} from '../plan.js';
import {parseCsvRows} from '../csv.js';
import type {DataSource} from '@maxoperf/miniperf-sdk';

// A resolved value can be an echoed credential (including an encoded one).
// The general configuration parser includes the original input in its errors.
export function resolvedDuration(value:unknown,field:string){
  try {return durationMs(value);}
  catch {throw Error('Invalid '+field+' duration');}
}

type Scope = Record<string, unknown>;
// A primitive cannot change later, so only the rest needs a copy. Functions and symbols still fail to clone.
const copy=<T>(value:T):T=>value===null||typeof value!=='object'&&typeof value!=='function'&&typeof value!=='symbol'
  ?value:structuredClone(value);
function mapping(value: unknown, label: string): Scope {
  if (value === undefined) return {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${label} must be a mapping`);
  return value as Scope;
}

function checkKey(key: string) {
  if (!key || ['__proto__', 'constructor', 'prototype'].includes(key)) throw new Error('Invalid variable name');
}

/** A value that no earlier step has set. With `onFailure: next-transaction` it fails its own transaction only. */
export class MissingVariable extends Error {}

function lookup(scope: Scope, path: string): unknown {
  if (path === 'env' || path === 'secret' || path === 'tunnel') throw new Error('Use a named credential reference');
  let value: unknown = scope;
  for (const part of path.split('.')) {
    checkKey(part);
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) throw new MissingVariable(`Unknown variable: ${path}`);
    value = (value as Scope)[part];
  }
  if (value === undefined || typeof value === 'function') throw new MissingVariable(`Missing variable: ${path}`);
  return value;
}

/** Only template input is interpreted. Returned data is never parsed a second time. */
export function interpolate(value: unknown, scope: Scope): unknown {
  return visit(value,scope,new Set());
}

function visit(value:unknown,scope:Scope,ancestors:Set<object>):unknown {
  if (value && typeof value === 'object') {
    if (ancestors.has(value)) throw new Error('Cyclic template value');
    if (ancestors.size >= 128) throw new Error('Template nesting exceeds 128');
    ancestors.add(value);
    const result = Array.isArray(value)
      ? value.map(item=>visit(item,scope,ancestors))
      : Object.fromEntries(Object.entries(value).map(([key,item])=>{
          checkKey(key);
          return [key,visit(item,scope,ancestors)];
        }));
    ancestors.delete(value);
    return result;
  }
  if (typeof value !== 'string') return value;
  const exact = exactTemplate.exec(value);
  if (exact) return copy(lookup(scope, exact[1]));
  return value.replace(/\$\$\{|\$\{([^{}]*)\}/g, (_, key: string | undefined) => {
    if (key === undefined) return '${';
    const result = lookup(scope, key);
    if (typeof result === 'object') throw new Error(`Expected scalar variable: ${key}`);
    return String(result);
  });
}

const readOnly = new Set(['config', 'env', 'secret', 'tunnel', 'run', 'data', 'shared']);
const reserved = new Set([...readOnly, 'user', 'scenario', 'iteration', 'step', 'flow']);
/** A name that a variables section cannot declare. `user` and `shared` are scopes with their own rules. */
export const reservedVariable=(name:string)=>reserved.has(name)&&name!=='user'&&name!=='shared';
// Step writes are distinct from defaults, which may depend on fresh dataset rows.
const bindings=new WeakMap<Scope,{initial:Map<string,unknown>;written:Set<string>}>();
// A decision lasts for one iteration, even when its destination belongs to the user.
type PreviousBinding={value:unknown;present:boolean;createdParent?:Scope};
const decisionWrites=new WeakMap<Scope,Map<Scope,Map<string,PreviousBinding>>>();
function restoreDecisions(scope:Scope){
  const writes=decisionWrites.get(scope);
  if(!writes)return;
  // Children of newly created parents are unwound first. Keep any later ordinary writes.
  for(const [target,changes] of [...writes].reverse())for(const [key,prior] of changes){
    if(prior.createdParent&&target[key]===prior.createdParent&&Object.keys(prior.createdParent).length)continue;
    if(prior.present)target[key]=prior.value;
    else delete target[key];
  }
  decisionWrites.delete(scope);
}
export function resetNames(value:unknown):string[]{
  if(!Array.isArray(value)||value.some(name=>typeof name!=='string'||!/^[A-Za-z_]\w*$/.test(name)||
    reserved.has(name)||name==='loop'))throw Error('resetVariables expects a list of plain variable names');
  value.forEach(checkKey);
  return value;
}
export function resetVariables(scope:Scope,names:unknown){
  const state=bindings.get(scope);
  if(!state)throw Error('Variable reset requires an active iteration');
  for(const name of resetNames(names)){
    decisionWrites.get(scope)?.get(scope)?.delete(name);
    if(state.initial.has(name))scope[name]=copy(state.initial.get(name));
    else delete scope[name];
    state.written.delete(name);
  }
}
export function assign(scope: Scope, path: string, value: unknown, decision=false): void {
  const keys = path.split('.');
  keys.forEach(checkKey);
  if (readOnly.has(keys[0]) || (reserved.has(keys[0]) && (keys.length === 1 || keys[1] === 'id')))
    throw new Error(`Read-only variable: ${path}`);
  let target = scope;
  function set(key:string,next:unknown,createdParent?:Scope){
    if(decision){
      let writes=decisionWrites.get(scope);
      if(!writes)decisionWrites.set(scope,writes=new Map());
      let changes=writes.get(target);
      if(!changes)writes.set(target,changes=new Map());
      if(!changes.has(key))changes.set(key,{present:Object.hasOwn(target,key),value:target[key],createdParent});
    }else decisionWrites.get(scope)?.get(target)?.delete(key);
    target[key]=next;
  }
  for (const key of keys.slice(0, -1)) {
    if (!Object.hasOwn(target, key)) {
      const parent:Scope={};
      set(key,parent,parent);
    }
    if (target[key] === undefined) throw new Error(`Missing parent for ${path}`);
    target = mapping(target[key],path);
  }
  set(keys.at(-1)!,copy(value));
  if(!decision&&!reserved.has(keys[0])&&keys[0]!=='loop')bindings.get(scope)?.written.add(keys[0]);
}

function sharedKey(name: string): string {
  const key=name.replace(/^shared\./,'');
  checkKey(key);
  if (key.includes('.')) throw new Error('Expected a single shared variable name');
  return key;
}

type Waiter = {
  active(now:number):boolean;
  deliver(value:unknown):void;
  reject(reason:unknown):void;
};

function checkWait(timeoutMs:number, signal?:AbortSignal) {
  signal?.throwIfAborted();
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2147483647)
    throw new Error('Expected positive bounded timeout in milliseconds');
}

/** One instance per run. Named rendezvous, queue and variable namespaces are separate. */
export class SharedState {
  readonly values: Scope = Object.create(null);
  private readonly queues = new Map<string, unknown[]>();
  private readonly waiting = new Map<string, Set<Waiter>>();
  private readonly parties = new Map<string, number>();

  private subscribe(key: string, timeoutMs: number, signal?: AbortSignal): Promise<unknown> {
    return new Promise((resolve, reject) => {
      const deadline = performance.now()+timeoutMs;
      const group = this.waiting.get(key) ?? new Set<Waiter>();
      this.waiting.set(key, group);
      const cleanup = () => {
        clearTimeout(timer);
        listener?.[Symbol.dispose]();
        group.delete(waiter);
        if (!group.size) {
          this.waiting.delete(key);
          this.parties.delete(key);
        }
      };
      const leave = (reason:unknown) => {
        waiter.reject(reason);
        // A broken barrier must not carry participants over to the next generation.
        if (this.parties.has(key)) {
          const error = new Error(`Shared ${key} lost a participant`);
          for (const peer of group) peer.reject(error);
        }
      };
      const timeout = () => leave(new DOMException(`Shared ${key} timed out`,'TimeoutError'));
      const waiter:Waiter = {
        // A producer can run before a delayed timer or earlier in an abort dispatch.
        active(now) {
          if (signal?.aborted) leave(signal.reason);
          else if (now>=deadline) timeout();
          else return true;
          return false;
        },
        deliver(value) { cleanup(); resolve(value); },
        reject(reason) { cleanup(); reject(signal?.aborted ? signal.reason : reason); }
      };
      const timer = setTimeout(timeout,timeoutMs);
      const listener = signal && addAbortListener(signal,()=>leave(signal.reason));
      group.add(waiter);
    });
  }

  publish(name: string, value: unknown) {
    name=sharedKey(name);
    this.values[name] = structuredClone(value);
    const now = performance.now();
    this.waiting.get('variable:'+name)?.forEach(waiter => {
      if (waiter.active(now)) waiter.deliver(structuredClone(this.values[name]));
    });
  }

  async wait(name: string, timeoutMs: number, signal?: AbortSignal) {
    checkWait(timeoutMs,signal);
    name=sharedKey(name);
    return Object.hasOwn(this.values,name) ? structuredClone(this.values[name]) : this.subscribe('variable:'+name,timeoutMs,signal);
  }

  increment(name: string, delta = 1): number {
    name=sharedKey(name);
    const current = Object.hasOwn(this.values,name) ? this.values[name] : 0;
    if (typeof current !== 'number' || !Number.isSafeInteger(current) || !Number.isSafeInteger(delta) || !Number.isSafeInteger(current+delta))
      throw new Error(`Invalid shared counter: ${name}`);
    this.publish(name,current+delta);
    return current+delta;
  }

  push(name: string, value: unknown) {
    checkKey(name);
    const item = structuredClone(value);
    const now = performance.now();
    for (const waiter of this.waiting.get('queue:'+name) ?? []) {
      if (waiter.active(now)) return waiter.deliver(item);
    }
    const queue = this.queues.get(name) ?? [];
    queue.push(item);
    this.queues.set(name,queue);
  }

  async pop(name: string, timeoutMs: number, signal?: AbortSignal) {
    checkWait(timeoutMs,signal);
    checkKey(name);
    const queue = this.queues.get(name);
    if (!queue?.length) return this.subscribe('queue:'+name,timeoutMs,signal);
    const value = queue.shift();
    if (!queue.length) this.queues.delete(name);
    return value;
  }

  async barrier(name: string, count: number, timeoutMs: number, signal?: AbortSignal): Promise<void> {
    checkWait(timeoutMs,signal);
    checkKey(name);
    const key = 'barrier:'+name;
    if (!Number.isSafeInteger(count) || count < 1 || (this.parties.get(key) ?? count) !== count)
      throw new Error(`Invalid or inconsistent barrier size: ${name}`);
    const group = this.waiting.get(key);
    if ((group?.size ?? 0)+1 === count) {
      const now = performance.now();
      for (const peer of group ?? []) {
        if (!peer.active(now)) throw new Error(`Shared ${key} lost a participant`);
      }
      group?.forEach(peer => peer.deliver(null));
      return;
    }
    const waiting = this.subscribe(key,timeoutMs,signal);
    if (this.waiting.has(key)) this.parties.set(key,count);
    await waiting;
  }
}

export interface VariableOptions {
  datasets?:ReturnType<typeof prepareDatasets>;
  profile?: string;
  env?: Record<string, string | undefined>;
  secrets?: Record<string, string>;
  tunnel?: Record<string,string>;
  run?: Scope;
  /** Zero-based runner partition of the dataset, assigned before starting users. */
  partition?: {index:number; count:number};
}

function rowsFromFile(root:string, file:unknown, delimiter?:string): Scope[] {
  if (typeof file !== 'string' || !file) throw new Error('Expected dataset file path');
  const base=realpathSync(root);
  const path=realpathSync(resolve(base,file));
  const rel=relative(base,path);
  if (isAbsolute(rel) || rel==='..' || rel.startsWith('..'+sep)) throw new Error('Dataset outside project');
  if (!statSync(path).isFile()) throw new Error('Expected regular dataset file');
  return parseDatasetCsv(readFileSync(path,'utf8'),delimiter);
}

export function parseDatasetCsv(text:string,delimiter=','):Scope[]{
  const [names,...rows]=parseCsvRows(text.replace(/^\uFEFF/,''),true,'dataset',{skipBlankLines:true,delimiter});
  if (!names || new Set(names).size!==names.length) throw new Error('Missing or duplicate CSV column names');
  names.forEach(checkKey);
  return rows.map((row,i)=>{
    if (row.length!==names.length) throw new Error(`Invalid CSV width at row ${i+2}`);
    return Object.fromEntries(names.map((name,j)=>[name,row[j]]));
  });
}

/** Only a run loads plugins, so nothing else can read rows from one. */
export class PluginDatasetUnavailable extends Error {
  constructor(name:string){super('Dataset '+name+' comes from a plugin and is available only during a run.');}
}
export class DatasetExhausted extends Error {
  readonly diagnostic;
  /** With `exhaustion: stop` the end of the rows ends the user and is no failure. */
  readonly stop:boolean;
  constructor(name:string,required?:number,available?:number,stop=false){
    // Without counts, the rows ran out during the run.
    const detail=required===undefined ? '' : 'needs '+required+' rows, found '+available;
    super('Dataset exhausted: '+name+(detail && ' '+detail));
    this.stop=stop;
    // Dataset names and record contents belong to the workspace.
    this.diagnostic={code:'dataset_exhausted',message:'A dataset '+(detail||'ran out of rows during the run')+'.'};
  }
}

/** `miniperf:rows` and `miniperf:file`: where the rows of a dataset without `generate` or a plugin come from. */
export const builtinDataSources={
  rows:(spec:Scope,_root:string):unknown=>spec.rows,
  file:(spec:Scope,root:string):unknown=>rowsFromFile(root,spec.file,csvDelimiter(spec)),
};

/** `delimiter` of a file dataset: one character or `tab`. */
function csvDelimiter(spec:Scope):string|undefined {
  const {delimiter}=spec;
  if(delimiter===undefined)return;
  const one=delimiter==='tab'?'\t':delimiter;
  if(typeof one!=='string'||[...one].length!==1||/["\r\n]/.test(one))
    throw new Error('delimiter must be one character other than a quote or a line break, or tab');
  return one;
}

function dataset(name:string, raw:unknown, root:string, partition:Required<VariableOptions>['partition'], source?:DataSource,
  read=builtinDataSources) {
  checkKey(name);
  const spec = mapping(raw,'Dataset '+name);
  const allocation = spec.allocation ?? 'unique-per-user';
  const exhaustion = spec.exhaustion ?? 'error';
  if ((allocation!=='unique-per-user' && allocation!=='unique-per-iteration') ||
      (exhaustion!=='error' && exhaustion!=='reuse' && exhaustion!=='stop') ||
      ['rows','file','generate','plugin'].filter(k=>Object.hasOwn(spec,k)).length!==1 ||
      (Object.hasOwn(spec,'with')&&!Object.hasOwn(spec,'plugin')) ||
      Object.keys(spec).some(k=>!['rows','file','generate','plugin','with','allocation','exhaustion','delimiter'].includes(k)))
    throw new Error('Invalid dataset declaration: '+name);
  if (Object.hasOwn(spec,'delimiter')&&!Object.hasOwn(spec,'file'))
    throw new Error('Dataset '+name+': delimiter needs a file');
  try {csvDelimiter(spec);} catch(error) {throw new Error('Dataset '+name+': '+(error as Error).message);}
  const generated=spec.generate===undefined ? undefined : mapping(spec.generate,'Dataset generator');
  const plugin=spec.plugin!==undefined;
  if (plugin&&!source) return {name,allocation,requireRows(_count:number){},next(_plannedIndex?:number):unknown{
    throw new PluginDatasetUnavailable(name);
  }};
  const rows=generated||source ? [] : read[spec.file===undefined?'rows':'file'](spec,root);
  if (!Array.isArray(rows)) throw new Error('Expected dataset rows: '+name);
  // A source without a length can only be read until it ends.
  const count=source ? source.length??Infinity : rows.length;
  if (source&&source.length!==undefined&&(!Number.isSafeInteger(source.length)||source.length<0))
    throw new Error('Dataset '+name+': the data source length must be a whole number');
  if (source&&exhaustion==='reuse'&&source.length===undefined)
    throw new Error('Dataset '+name+': exhaustion: reuse needs a data source with a length');
  let cursor=0;
  return {name,allocation, requireRows(wanted:number){
    const required=exhaustion==='reuse'?1:wanted;
    if (!generated && exhaustion!=='stop' && count<required)
      throw new DatasetExhausted(name,required,count);
  }, next(plannedIndex?:number) {
    // Timed sessions consume a worker-local stripe. Fixed plans can address
    // the original rows directly, even when workers have unequal demand.
    const fixed=plannedIndex!==undefined;
    const start=fixed?0:partition.index;
    const stride=fixed?1:partition.count;
    const index=plannedIndex??cursor++;
    const row=start+index*stride;
    if (!Number.isSafeInteger(row+1)||row<0) throw new Error('Invalid dataset index: '+name);
    if (generated) return interpolate(generated,{row:{id:row+1}});
    // A reusing dataset with fewer rows than workers gives this worker's stripe nothing, so share the whole file.
    const whole=exhaustion==='reuse'&&count>0&&start>=count;
    const first=whole?0:start,step=whole?1:stride;
    const available=Math.ceil((count-first)/step);
    if (available<=0 || (index>=available && exhaustion!=='reuse'))
      throw new DatasetExhausted(name,undefined,undefined,exhaustion==='stop');
    const at=first+(index%available)*step;
    const found=source ? source.row(at) : rows[at];
    if (source&&found===undefined) throw new DatasetExhausted(name,undefined,undefined,exhaustion==='stop');
    return structuredClone(mapping(found,'Dataset row'));
  }};
}

// Temporary getters allow forward references. Force all bindings before execution.
function declare(target:Scope, definitions:Scope, scope:Scope):()=>void {
  const keys=Object.keys(definitions);
  for (const name of keys) {
    checkKey(name);
    if (Object.hasOwn(target,name)) throw new Error('Read-only variable: '+name);
    let resolving=false;
    Object.defineProperty(target,name,{enumerable:true,configurable:true,get(){
      if (resolving) throw new Error('Variable cycle at '+name);
      resolving=true;
      const value=interpolate(definitions[name],scope);
      Object.defineProperty(target,name,{value,enumerable:true,writable:true,configurable:true});
      return value;
    }});
  }
  return ()=>{ for (const key of keys) void target[key]; };
}

export function profileValues(project:Scope,profile?:string){
  const profiles=mapping(project.profiles,'profiles');
  const raw={...mapping(project.config,'config')};
  const sources:Record<string,string>=Object.fromEntries(Object.keys(raw).map(key=>[key,'config']));
  const active=new Set<string>();
  const applied=new Set<string>();
  function apply(name:unknown) {
    if (typeof name !== 'string' || !Object.hasOwn(profiles,name)) throw new Error('Unknown profile: '+String(name));
    if (active.has(name)) throw new Error('Profile cycle at '+name);
    if (applied.has(name)) return;
    active.add(name);
    const {extends:parents=[],...values}=mapping(profiles[name],'profile');
    for (const parent of Array.isArray(parents) ? parents : [parents]) apply(parent);
    for (const [key,value] of Object.entries(values)) {
      checkKey(key);
      raw[key]=value;
      sources[key]='profiles.'+name;
    }
    active.delete(name);
    applied.add(name);
  }
  if (profile!==undefined) apply(profile);
  return {raw,sources};
}

export function prepareDatasets(project:Scope,root:string,plans:Journey[],partition={index:0,count:1},
  sources?:ReadonlyMap<string,DataSource>,read=builtinDataSources){
  const datasets=Object.entries(mapping(project.datasets,'datasets')).map(([name,spec])=>dataset(name,spec,root,partition,sources?.get(name),read));
  // Each fixed execution reserves a contiguous block in document order.
  // Partitioning changes who runs a slot, never which record it consumes.
  const blocks=new Map<Journey,{start:number;firstUser:number;width:number}>();
  if(datasets.length&&plans.length&&plans.every(plan=>plan.pacing.durationMs===null)){
    let start=0,firstUser=1;
    for(const plan of plans){
      const width=plan.concurrency*plan.browsers.length;
      blocks.set(plan,{start,firstUser,width});
      start+=width*plan.pacing.iterations!;
      if(!Number.isSafeInteger(start))throw Error('Dataset plan exceeds the safe row count');
      firstUser+=width;
    }
    for(const d of datasets)d.requireRows(d.allocation==='unique-per-iteration'?start:firstUser-1);
  }
  return {datasets,blocks};
}

/** The plain values in a value, each object once: a page script may return one that holds itself, or one that is very deep. */
function* leaves(value:unknown,keys=false):Generator<unknown> {
  const seen=new Set<object>(),rest=[value];
  while(rest.length) {
    const item=rest.pop();
    if(!item||typeof item!=='object')yield item;
    else if(!seen.has(item)) {
      seen.add(item);
      if(keys)yield* Object.keys(item);
      for(const child of Object.values(item))rest.push(child);
    }
  }
}

export function createVariables(project:Scope,root:string,options:VariableOptions={}) {
  const partition=options.partition??{index:0,count:1};
  if (!Number.isSafeInteger(partition.index) || !Number.isSafeInteger(partition.count) ||
      partition.index<0 || partition.index>=partition.count) throw new Error('Invalid dataset partition');
  const {datasets,blocks}=options.datasets??prepareDatasets(project,root,[],partition);
  const {raw,sources}=profileValues(project,options.profile);
  const base={
    tunnel:Object.freeze({...options.tunnel}),
    env:Object.freeze({...options.env}),
    secret:Object.freeze({...options.secrets}),
    run:Object.freeze(structuredClone(options.run??{})),
  };
  const config:Scope={};
  declare(config,raw,{...base,config})();
  Object.freeze(config);
  const shared=new SharedState();
  const common={...base,config,shared:shared.values};
  const definitions=mapping(project.variables,'variables');
  declare(shared.values,mapping(definitions.shared,'variables.shared'),common)();
  // Values to mask for the whole run. Matching by value follows them through
  // interpolation, assignments, shared state and tool pass-through.
  const sensitive=new Set(Object.values(base.secret).filter(Boolean));
  const contains=(value:unknown):boolean=>{
    for(const item of leaves(value))if(typeof item==='string')for(const secret of sensitive)if(item.includes(secret))return true;
    return false;
  };
  function mark(value:unknown,explicit=false) {
    for(const item of leaves(value))if(typeof item==='string'||typeof item==='number'){
      const text=String(item);
      if(text&&(explicit||text.length>=4))sensitive.add(text);
    }
  }
  // The longest first, so that no part of a value stays behind. Sorted again only when values came in: a page can return very many.
  let ordered:string[]=[];
  return {
    config,sources,shared,sensitive,mark,contains,
    /** The masked parts of a value that leaves this runner. */
    marksIn(value:unknown):string[] {
      const texts:string[]=[];
      for(const item of leaves(value,true))if(typeof item==='string'||typeof item==='number')texts.push(String(item));
      return [...sensitive].filter(mark=>texts.some(text=>text.includes(mark)));
    },
    redact(text:string) {
      if(ordered.length!==sensitive.size)ordered=[...sensitive].sort((a,b)=>b.length-a.length);
      return ordered.reduce((s,key)=>s.includes(key)?s.replaceAll(key,'[REDACTED]'):s,text);
    },
    user(id:number,scenario:Scope={},plan?:Journey) {
      const block=plan&&blocks.get(plan);
      if (!Number.isSafeInteger(id) || id<1) throw new Error('Expected positive user ID');
      const data:Scope={};
      const user:Scope={id};
      const locals=mapping(scenario.variables,'scenario variables');
      if (Object.hasOwn(locals,'shared')) throw new Error('Declare shared variables at project level');
      const defaults={...definitions,...locals};
      delete defaults.user;
      delete defaults.shared;
      for(const key of Object.keys(defaults)) if (reserved.has(key)) throw new Error('Reserved scope: '+key);
      const userValues={...mapping(definitions.user,'variables.user'),...mapping(locals.user,'scenario variables.user')};
      let started=false;
      const persist=(scenario.variablesLifetime??project.variablesLifetime)==='virtualUser';
      let prior:Scope|undefined;
      return (iteration:number):Scope=>{
        const plannedRow=block?block.start+(iteration-1)*block.width+(id-block.firstUser):undefined;
        if (!Number.isSafeInteger(iteration) || iteration<1) throw new Error('Expected positive iteration ID');
        if(prior)restoreDecisions(prior);
        for (const d of datasets) {
          if (d.allocation==='unique-per-iteration') data[d.name]=d.next(plannedRow);
          else if (!started) data[d.name]=d.next(plannedRow===undefined?undefined:id-1);
        }
        const result:Scope={...common,user,data:{...data},iteration:{id:iteration},scenario:{},flow:{},step:{}};
        const initialize=declare(result,defaults,result);
        if (!started) {
          declare(user,userValues,result)();
          started=true;
        }
        initialize();
        const initial=new Map(Object.keys(defaults).map(name=>[name,copy(result[name])]));
        const written=new Set<string>();
        if(prior&&persist){
          for(const name of bindings.get(prior)!.written){
            if(Object.hasOwn(prior,name))result[name]=copy(prior[name]);
            else delete result[name];
            written.add(name);
          }
        }
        bindings.set(result,{initial,written});
        prior=result;
        return result;
      };
    }
  };
}

// A page may only receive explicitly selected ordinary variables. Reset snapshots
// stay on the runner unless the script is also allowed to read that name.
export function scriptInputs(scope:Scope,read:string[],reset:string[]) {
  const state=bindings.get(scope);
  if(!state)throw Error('Script variables require an active iteration');
  const select=(names:string[],get:(name:string)=>unknown)=>Object.fromEntries(names.map(name=>{
    const value=get(name);
    return [name,typeof value==='string'?value:JSON.stringify(value)];
  }));
  return {
    values:select(read.filter(name=>Object.hasOwn(scope,name)),name=>scope[name]),
    start:select(reset.filter(name=>read.includes(name)&&state.initial.has(name)),name=>state.initial.get(name))
  };
}

/** Variables this iteration has written, for the mixed-load broker. */
export function writtenValues(scope:Scope):Scope{
  const written=bindings.get(scope)?.written??new Set<string>();
  return Object.fromEntries([...written].filter(name=>Object.hasOwn(scope,name)).map(name=>[name,structuredClone(scope[name])]));
}

export function unsetVariable(scope:Scope,name:string){
  resetNames([name]);
  decisionWrites.get(scope)?.get(scope)?.delete(name);
  delete scope[name];
  bindings.get(scope)?.written.add(name);
}
