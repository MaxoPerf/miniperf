import {masksItsFiles} from '../load/mask-files.js';
import { randomUUID } from 'node:crypto';
import {ensureClassic} from '../../installers/runtimes.js';
import { requestLeaves } from '../load/transaction-requests.js';
import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import { readAbExchanges, type AbExchangeScope } from './ab-exchange.js';
import { closeSync, openSync } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import type { LifecycleContext, LifecycleInstance, LifecycleModule, SampleEvent } from '@maxoperf/miniperf-sdk';
import { durationMs, mapping } from '../../plan.js';
import { AbSingleResponse } from './ab-status.js';
import { completeTimingReport, uniformResponseClass } from './ab-population.js';
import { createReplayReader } from '../replay.js';

type Obj = Record<string,unknown>;
const positive=(v:unknown, fallback:number, label:string) => {const n=v ?? fallback; if(typeof n!=='number'||!Number.isSafeInteger(n)||n<1||n>10_000_000)throw new Error(`${label} must be a positive integer`);return n;};
function request(config:Obj) {
  const scenario=mapping(config.scenario,'scenario');
  const extra=Object.keys(scenario).filter(k=>!['requests','headers','keepalive','timeout'].includes(k));
  if(extra.length)throw new Error(`Unsupported ab scenario fields: ${extra.join(', ')}`);
  if(!Array.isArray(scenario.requests)||!scenario.requests.length)throw new Error('ab requires one GET request');
  const leaves=requestLeaves(scenario.requests,'ab');
  const first=leaves.next().value;
  const multiple=!leaves.next().done;
  const item=typeof first==='string'?{url:first}:mapping(first,'request');
  const unknown=Object.keys(item).filter(k=>!['url','method','headers','label','keepalive'].includes(k));
  if(unknown.length)throw new Error(`Unsupported ab request fields: ${unknown.join(', ')}`);
  if(typeof item.url!=='string')throw new Error('ab URL is required');
  const url=new URL(item.url);if(!['http:','https:'].includes(url.protocol)||url.username||url.password||url.hash)throw new Error('ab requires an HTTP URL without credentials or fragment');
  if(item.method!==undefined && (typeof item.method!=='string'||item.method.toUpperCase()!=='GET'))throw new Error('ab supports GET only');
  if(item.label!==undefined && (typeof item.label!=='string'||!item.label))throw new Error('Invalid ab label');
  const headers={...mapping(scenario.headers,'scenario headers'),...mapping(item.headers,'request headers')};
  for(const [name,value] of Object.entries(headers))if(!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(name)||typeof value!=='string'||/[\r\n]/.test(value))throw new Error('Invalid ab header');
  if(scenario.keepalive!==undefined && typeof scenario.keepalive!=='boolean')throw new Error('ab keepalive must be boolean');
  if(item.keepalive!==undefined && typeof item.keepalive!=='boolean')throw new Error('ab request keepalive must be boolean');
  return {url:url.href, label:typeof item.label==='string'?item.label:url.href, headers:headers as Record<string,string>, keepalive:item.keepalive??scenario.keepalive??true, timeout:scenario.timeout, multiple};
}
class ApacheBench implements LifecycleInstance {
  private child?:ChildProcess; private done=false; private code:number|null=null; private childError?:Error; private signalName:NodeJS.Signals|null=null;
  private dir=''; private output=''; private binary=''; private args:string[]=[]; private drained=false; private label='';
  private exchange?:AbExchangeScope;
  private exchangeDrain?:Promise<number>;
  private expectedCount=0;
  private readonly partitionId=randomUUID();
  private concurrency=1;
  private single?:AbSingleResponse;
  private fixedPopulation?:number;
  constructor(private readonly config:Obj) {}
  async prepare(context:LifecycleContext) {
    const accepted=['executor','scenario','scenarioId','scenario-id','scenarioName','projectDir','artifactsDir','moduleSettings','captureErrorBodies','delay','start-at','concurrency','iterations','hold-for'];
    const unknown=Object.keys(this.config).filter(k=>!accepted.includes(k));if(unknown.length)throw new Error(`Unsupported ab execution options: ${unknown.join(', ')}`);
    if(typeof this.config.scenarioId!=='string'||!this.config.scenarioId)throw new Error('ab requires scenarioId');
    const req=request(this.config); this.label=req.label;
    if(req.multiple)await context.emit({kind:'diagnostic',severity:'warning',timestamp:Date.now(),executor:'ab',message:'ab uses only the first request'});
    const settings=mapping(this.config.moduleSettings,'moduleSettings');if(Object.keys(settings).some(k=>k!=='path' && k!=='result-format'))throw new Error('Unsupported ab module option');
    if(settings['result-format']!==undefined && settings['result-format']!=='exchange-v1')throw new Error('Unsupported ab result-format');
    const binary=settings.path??process.env.MINIPERF_AB_PATH??(await ensureClassic('ab',{signal:context.signal})).binary;if(typeof binary!=='string'||!binary)throw new Error('Invalid ab executable path');this.binary=binary;
    const concurrency=positive(this.config.concurrency,1,'concurrency');const iterations=positive(this.config.iterations,1,'iterations');
    this.concurrency=concurrency;
    const hold=this.config['hold-for']===undefined ? undefined : Math.ceil(durationMs(this.config['hold-for'])/1000);
    if(hold!==undefined && hold<=0)throw new Error('ab hold-for must be positive');
    const count=hold===undefined ? concurrency*iterations : 0;
    if(!Number.isSafeInteger(count)||count>10_000_000)throw new Error('ab request count exceeds limit');
    if (settings['result-format'] === 'exchange-v1') {
      if (!req.url.startsWith('http:') || this.config['hold-for'] !== undefined || concurrency > 64)
        throw new Error('ab exchange-v1 requires fixed-count HTTP GET with concurrency at most 64');
      try {
        const {stdout} = await promisify(execFile)(binary, ['--miniperf-exchange-version'], {timeout:3000,maxBuffer:16384,signal:context.signal});
        if (stdout.trim() !== 'miniperf-ab-exchange-v1') throw new Error('version mismatch');
      } catch { throw new Error('ab exchange-v1 requires a compatible instrumented ApacheBench executable'); }
      this.exchange = {scenarioId:this.config.scenarioId,scenarioRef:typeof this.config.scenarioName==='string' ? this.config.scenarioName : undefined,
        executor:'ab',label:req.label,url:req.url,concurrency,partitionId:this.partitionId,capture:this.config.captureErrorBodies===true};
      this.expectedCount=count;
    } else if(this.config.captureErrorBodies===true) await context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'ab',message:'ab cannot capture failed-exchange bodies'});
    const root=resolve(typeof this.config.artifactsDir==='string'?this.config.artifactsDir:tmpdir());await mkdir(root,{recursive:true});this.dir=await mkdtemp(join(root,'ab-'));this.output=join(this.dir,'samples.tsv');
    // The GNUplot report is sorted by duration, independently of status/header order. Exactly one
    // request has an unambiguous join. Under TLS, native verbosity also prints session details.
    if (!this.exchange && count === 1 && this.config['hold-for'] === undefined && req.url.startsWith('http:')) this.single=new AbSingleResponse();
    // Stock ab applies the same per-document length check to reused and
    // closed connections. Keep that check enabled for the population proof.
    if (!this.exchange && count > 0 && !this.single && this.config['hold-for'] === undefined) {
      this.fixedPopulation = count;
    }
    this.args=[...(this.single ? ['-v','3'] : []),'-c',String(concurrency),...(hold!==undefined?['-t',String(hold)]:['-n',String(count)]),'-g',this.output,...(req.keepalive?['-k']:[]),...(req.timeout!==undefined?['-s',String(Math.ceil(durationMs(req.timeout)/1000))]:[]),...Object.entries(req.headers).flatMap(([k,v])=>['-H',`${k}: ${v}`]),req.url];
  }
  async startup(context:LifecycleContext) {
    if(context.signal.aborted)throw context.signal.reason??new Error('Run aborted');
    const out=openSync(join(this.dir,'stdout.log'),'w',0o600),err=openSync(join(this.dir,'stderr.log'),'w',0o600);
    const env={...process.env};
    delete env.MINIPERF_AB_EXCHANGE_FD3;
    if(this.exchange)env.MINIPERF_AB_EXCHANGE_FD3=this.exchange.capture?'capture':'timing';
    try {this.child=spawn(this.binary,this.args,{cwd:this.dir,env,stdio:['ignore',this.single ? 'pipe' : out,err,...(this.exchange ? ['pipe' as const] : [])],detached:process.platform!=='win32'});
      if(this.exchange) {
        const pipe=this.child.stdio[3];
        if(!(pipe instanceof Readable))throw new Error('ab exchange-v1 pipe unavailable');
        this.exchangeDrain=readAbExchanges(pipe,this.exchange,context).catch(error=>{this.childError=error;this.child?.kill();return 0;});
      }
      this.child.stdout?.on('data',(chunk:Buffer)=>this.single?.append(chunk));
      this.child.once('error',error=>{this.childError=error;});this.child.once('close',(code,signal)=>{this.code=code;this.signalName=signal;this.done=true;});}
    finally{closeSync(out);closeSync(err);}
  }
  async check(context: LifecycleContext) {
    if (!this.done) return false;
    if (this.drained && this.exchange) return true;
    const exchanged = await this.exchangeDrain;
    if (this.childError) throw this.childError;
    if (this.exchange) {
      if (this.code !== 0) throw new Error(`ab exited ${this.code ?? this.signalName}; see ${this.dir}`);
      if (exchanged !== this.expectedCount || !await completeTimingReport(this.output,this.expectedCount))
        throw new Error('Incomplete ab exchange-v1 native result population');
      this.drained=true;
      return true;
    }
    if (!this.drained) {
      this.drained = true;
      const reader = createReplayReader({
        'data-file': this.output,
        scenarioId: this.config.scenarioId,
        scenarioName: this.config.scenarioName,
      });
      const capture = this.single?.finish();
      if (capture) await writeFile(join(this.dir, 'stdout.log'), capture.summary, { mode: 0o600 });
      const output = await readFile(join(this.dir, 'stdout.log'), 'utf8');
      let code: string | undefined;
      let uniform: ReturnType<typeof uniformResponseClass>;
      const routed: LifecycleContext = {
        ...context,
        emit: async (event: SampleEvent) => {
          const source: SampleEvent = { ...event, executor: 'ab', label: this.label,
            concurrency: this.concurrency, partitionId: this.partitionId };
          if (!code && !uniform) return context.emit(source);
          const { outcomeAvailability: _, ...timing } = source;
          const outcome = code ? (code.startsWith('2') ? 'passed' : 'failed_error_code') : uniform;
          return context.emit({
            ...timing,
            kind: 'observation',
            outcome,
            ...(code && { responseCode: code }),
            ...(code && outcome === 'failed_error_code' && { error: { code, message: 'HTTP ' + code } }),
          });
        },
      };
      let exists = true;
      try {
        await access(this.output);
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') exists = false;
        else throw e;
      }
      if (exists) {
        if (this.code === 0 && capture?.code && (await stat(this.output)).size <= 4096) {
          const lines = (await readFile(this.output, 'utf8')).trimEnd().split(/\r?\n/);
          if (lines.length === 2 && lines[0] === 'starttime\tseconds\tctime\tdtime\tttime\twait')
            code = capture.code;
        }
        if (this.code === 0 && this.fixedPopulation) {
          const candidate = uniformResponseClass(output, this.fixedPopulation);
          if (candidate && (await completeTimingReport(this.output, this.fixedPopulation)))
            uniform = candidate;
        }
        // A summary where every response was non-2xx proves the failure, however long the run was.
        const total = (name: string) => Number(new RegExp(`^${name}:\\s*(\\d+)`, 'm').exec(output)?.[1] ?? 0);
        if (!code && !uniform && total('Complete requests') > 0 && total('Non-2xx responses') >= total('Complete requests'))
          uniform = 'failed_error_code';
        await reader.poll(routed, true);
        if (this.code === 0 && !reader.seen) throw new Error('ab completed without result samples');
      } else if (this.code === 0) throw new Error('ab completed without a native result file');
      const fields = ['Complete requests', 'Failed requests', 'Non-2xx responses'].flatMap((name) => {
        const match = new RegExp(`^${name}:\\s*(\\d+)`, 'm').exec(output);
        return match ? [`${name}: ${match[1]}`] : [];
      });
      await context.emit({
        kind: 'diagnostic',
        timestamp: Date.now(),
        executor: 'ab',
        message: `ab ${code ? 'observed one HTTP response' : uniform ? 'verified uniform HTTP outcome' : 'per-request outcomes unavailable'}; ${fields.join('; ')}`,
      });
    }
    if (this.code !== 0)
      throw new Error(`ab exited ${this.code ?? `on ${this.signalName}`}; see ${this.dir}`);
    return true;
  }
  async postProcess(context:LifecycleContext){
    if(!this.done||this.drained)return;
    if(!context.signal.aborted){await this.check(context);return;}
    // An interrupted run still reports the requests ab completed. The stop itself already decides
    // the verdict, so the stopped process is not a second failure.
    await this.check({...context,signal:AbortSignal.timeout(10_000)}).catch(error=>context.emit({kind:'diagnostic',timestamp:Date.now(),executor:'ab',message:`Interrupted ab results: ${(error as Error).message}`}));
  }
  // ApacheBench writes its results on SIGINT; SIGTERM discards them.
  async shutdown(){if(!this.child||this.done||!this.child.pid)return;const child=this.child;try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGINT');else child.kill('SIGINT');}catch(e){if((e as NodeJS.ErrnoException).code!=='ESRCH')throw e;}await new Promise<void>(resolve=>{if(this.done)return resolve();const timer=setTimeout(()=>{try{if(process.platform!=='win32')process.kill(-child.pid!,'SIGKILL');else child.kill('SIGKILL');}catch{}},3000);child.once('close',()=>{clearTimeout(timer);resolve();});});}
}
export const abExecutor:LifecycleModule={create(config){const engine=new ApacheBench(mapping(config,'ab execution'));return masksItsFiles(engine,()=>engine['dir']);}};
