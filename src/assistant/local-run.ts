import {spawn} from 'node:child_process';
import {createHash, randomBytes, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {access, mkdtemp, open, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {compileConfig} from '../config.js';
import {compilePlan, isObject} from '../plan.js';
import type {ActiveControlRegistry} from '../controls/registry.js';
import {parseDocument} from 'yaml';
import {childUsageEnv} from '../usage.js';

const MAX_SOURCE_BYTES = 64 * 1024;
const MAX_REQUESTS = 100;
const MAX_VUS = 8;
const WALL_TIMEOUT = 60_000;
const CLI = fileURLToPath(new URL('../cli.js',import.meta.url));
const safeSystemPath = process.platform === 'darwin' ? '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin' : '/usr/local/bin:/usr/bin:/bin';

export interface LocalRunPlan {
  path: string;
  planDigest: string;
  origin: string;
  targets: string[];
  limits: {initialVus:number; maxVus:number; iterations:number; maxRequests:number; timeoutMs:number};
}
// What a journey approval shows beyond the versioned plan: its actions and admission schedule.
export const reviewedSchedule=new WeakMap<LocalRunPlan,{steps:unknown[];durationMs:number;arrivalRate:number}>();
export interface LocalRunHandle {
  runId: string; sessionId: string; runnerId: string; plan: LocalRunPlan;
  socketPath: string; token: string;
  state: 'running'|'exited'; exitCode: number|null; signal: string|null;
  /** Journey runs execute in this process and are controlled without IPC. */
  journey?: {registry:ActiveControlRegistry; completed:number; failed:number};
}
interface OwnedRun {
  handle: LocalRunHandle;
  stop: () => void;
  done: Promise<void>;
}
type Fields = Record<string,unknown>;

function allowed(value:unknown,keys:readonly string[],where:string):Fields {
  if (!isObject(value) || Object.keys(value).some(key=>!keys.includes(key)))
    throw Error(`Unsupported ${where} in approved local run`);
  return value;
}
function positive(value:unknown,max:number,name:string):number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > max)
    throw Error(`${name} must be an integer from 1 to ${max}`);
  return value;
}
function inside(root:string,actual:string) {
  const part=relative(root,actual);
  return part !== '..' && !part.startsWith('..'+sep) && !isAbsolute(part);
}
export function checkedOrigin(text:string) {
  let url:URL;
  try {url=new URL(text);} catch {throw Error('A literal loopback HTTP fixture origin is required');}
  if (url.protocol!=='http:' || url.hostname !== '127.0.0.1' || !url.port || text!==url.origin && text!==url.origin+'/')
    throw Error('A literal loopback HTTP fixture origin with an explicit port is required');
  return url.origin;
}
export function checkedRequest(input:unknown,origin:string) {
  const req=typeof input==='string' ? {url:input} : allowed(input,['url','label','method'],'request field');
  if (req.method!==undefined && req.method!=='GET') throw Error('The local run profile permits GET requests only');
  if (typeof req.url!=='string' || req.url.length>1024 || !req.url.startsWith(origin+'/') || /[\s\\?#$]/.test(req.url))
    throw Error('Each target must be an absolute, literal URL at the approved fixture origin');
  const url = new URL(req.url);
  if (url.origin!==origin || url.href!==req.url) throw Error('Fixture URLs must use their canonical path and approved origin');
  if (req.label!==undefined && (typeof req.label!=='string' || !/^[\w. -]{1,80}$/.test(req.label) || ['miniperf-internal','miniperf-boundary'].includes(req.label)))
    throw Error('Invalid local request label');
  return {url:url.href,method:'GET',...(req.label!==undefined && {label:req.label})};
}

async function sourceFile(root:string,input:string) {
  if (!input || input.length>1024 || isAbsolute(input) || input.split(/[\\/]/).includes('..')) throw Error('A workspace-relative plan is required');
  const path=resolve(root,input);
  if (!inside(root,path) || await realpath(path)!==path) throw Error('Local plans must be regular files inside the workspace without symlinks');
  const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try {
    const info=await fd.stat();
    // Check the opened inode before reading. An ancestor can be replaced after the path check.
    const actual=process.platform==='linux' ? await realpath('/proc/self/fd/'+fd.fd) : await realpath(path);
    const current=await stat(actual);
    if (!info.isFile() || info.size>MAX_SOURCE_BYTES || actual!==path || current.dev!==info.dev || current.ino!==info.ino)
      throw Error('Local plan must be a bounded regular workspace file');
    const buffer=Buffer.alloc(MAX_SOURCE_BYTES+1);
    let used=0;
    while (used<buffer.length) {
      const chunk=await fd.read(buffer,used,buffer.length-used,used);
      if (!chunk.bytesRead) break;
      used+=chunk.bytesRead;
    }
    if (used>MAX_SOURCE_BYTES) throw Error('Local plan exceeds the byte limit');
    return {path:relative(root,path),text:new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(buffer.subarray(0,used))};
  } finally {await fd.close();}
}

function isJourney(text:string) {
  let value:unknown;
  try {
    const doc=parseDocument(text,{prettyErrors:false});
    if (doc.errors.length) return false;
    value=doc.toJS({maxAliasCount:0});
  } catch {return false;}
  return isObject(value) && isObject(value.scenarios) && Object.values(value.scenarios).some(item=>isObject(item) && 'steps' in item);
}

async function compile(root:string,input:string,origin:string) {
  const source=await sourceFile(root,input);
  if (isJourney(source.text)) {
    const {reviewJourney}=await import('./journey-run.js');
    return {journey:reviewJourney(root,source,origin)};
  }
  const compiled=await compileConfig([source.path],{cwd:root,env:{},readSource:async (_file,_dirs,kind)=>{
    if (kind!=='file') throw Error('Local run includes are unsupported');
    return {path:join(root,source.path),content:source.text};
  }});
  const raw=allowed(compiled.merged,['execution','scenarios','provisioning'],'top-level option');
  if (raw.provisioning!==undefined && raw.provisioning!=='local') throw Error('Local provisioning is required');
  if (!Array.isArray(raw.execution) || raw.execution.length!==1) throw Error('Exactly one local k6 execution is required');
  const execution=allowed(raw.execution[0],['executor','scenario','scenario-id','concurrency','iterations','cohort-control'],'execution option');
  if (execution.executor!=='k6') throw Error('The approved local run profile requires k6');
  if (execution['scenario-id']!==undefined && (typeof execution['scenario-id']!=='string' || !/^[\w.-]{1,64}$/.test(execution['scenario-id']))) throw Error('Invalid local scenario ID');
  const cohort=allowed(execution['cohort-control'],['max-vus'],'cohort setting');
  const maxVus=positive(cohort['max-vus'],MAX_VUS,'max-vus');
  const initialVus=positive(execution.concurrency??1,maxVus,'concurrency');
  const iterations=positive(execution.iterations,MAX_REQUESTS,'iterations');
  let scenario=execution.scenario;
  const name=typeof scenario==='string'?scenario:undefined;
  if (name!==undefined) {
    if (!/^[\w.-]{1,64}$/.test(name)) throw Error('Invalid local scenario name');
    scenario=allowed(raw.scenarios,[name],'scenario name')[name];
  } else if (raw.scenarios!==undefined) throw Error('Inline local runs cannot declare other scenarios');
  const requests=allowed(scenario,['requests'],'scenario field').requests;
  if (!Array.isArray(requests) || !requests.length || requests.length*iterations>MAX_REQUESTS) throw Error('Local request budget must be between 1 and 100 requests');
  const normalized=requests.map(req=>checkedRequest(req,origin));
  const spec={execution:[{executor:'k6',scenario:name??{requests:normalized},concurrency:initialVus,iterations,
    ...(execution['scenario-id']!==undefined && {'scenario-id':execution['scenario-id']}),'cohort-control':{'max-vus':maxVus}}],
    ...(name && {scenarios:{[name]:{requests:normalized}}})};
  compilePlan(spec);
  const limits={initialVus,maxVus,iterations,maxRequests:normalized.length*iterations,timeoutMs:WALL_TIMEOUT};
  const planDigest='sha256:'+createHash('sha256').update(JSON.stringify([root,source.path,source.text,origin,limits,spec])).digest('hex');
  return {spec,plan:{path:source.path,origin,limits,targets:normalized.map(r=>r.url),planDigest} as LocalRunPlan};
}

async function installedK6(root:string) {
  const explicit=process.env.MINIPERF_K6_PATH;
  if (explicit && !isAbsolute(explicit)) throw Error('The operator k6 executable must be an absolute installed path');
  const candidates=explicit?[explicit]:(process.env.PATH??safeSystemPath).split(delimiter).filter(isAbsolute).map(dir=>join(dir,'k6'));
  for (const candidate of candidates) {
    try {
      const path=await realpath(candidate);
      if (inside(root,path) || inside(root,candidate) || !(await stat(path)).isFile()) continue;
      await access(path,constants.X_OK);
      return path;
    } catch (e) {
      if (!['ENOENT','ENOTDIR','EACCES'].includes((e as NodeJS.ErrnoException).code??'')) throw e;
    }
  }
  throw Error('An installed k6 executable outside the workspace is required');
}

function leaseMarker(dir:string,token:string) {
  return join(dir,'.mcp-owner-'+createHash('sha256').update(token).digest('hex'));
}

// Only the detached, authenticated CLI child of this launcher gets an IPC channel and marker.
// The kernel closes this channel even when the owner cannot run its stdio shutdown handler.
export async function watchLocalRunOwner(path:string,token:string):Promise<void> {
  const dir=dirname(path);
  if (!process.send || dir!==process.cwd() || dir!==process.env.HOME || dir!==process.env.TMPDIR ||
      !/^mp-run-[a-zA-Z0-9]{6}$/.test(basename(dir)) || basename(path)!=='control.sock') return;
  try {await access(leaseMarker(dir,token));}
  catch (error) {if ((error as NodeJS.ErrnoException).code==='ENOENT') return;throw error;}
  const lost=()=>{
    try {process.kill(-process.pid,'SIGINT');} catch {process.kill(process.pid,'SIGINT');}
    setTimeout(async()=>{
      try {await rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:30});}
      finally {process.kill(-process.pid,'SIGKILL');}
    },1500);
  };
  if (!process.connected) lost();
  else {process.once('disconnect',lost);process.channel?.unref();}
}

export class LocalRunSessions {
  private readonly runs=new Map<string,OwnedRun>();
  private starting?:Promise<LocalRunHandle>;
  private closed=false;
  private constructor(private readonly root:string,private readonly origin:string) {}
  static async create(workspace:string, origin:string) {
    if (process.platform!=='linux' && process.platform!=='darwin') throw Error('Local run process groups require Linux or macOS');
    const root=await realpath(workspace);
    if (!(await stat(root)).isDirectory()) throw Error('Local run workspace must be a directory');
    return new LocalRunSessions(root,checkedOrigin(origin));
  }
  async review(path:string):Promise<LocalRunPlan> {
    if (this.closed) throw Error('Local run session is closed');
    const compiled=await compile(this.root,path,this.origin);
    return 'journey' in compiled ? compiled.journey!.plan : compiled.plan;
  }
  get(runId:string):LocalRunHandle {
    const run=this.runs.get(runId);
    if (!run || this.closed) throw Error('Unknown local run in this workspace session');
    return run.handle;
  }
  async start(path:string,planDigest:string):Promise<LocalRunHandle> {
    if (this.closed || this.starting || [...this.runs.values()].some(r=>r.handle.state==='running')) throw Error('Local run session is closed or busy');
    this.starting=this.launch(path,planDigest);
    try {return await this.starting;} finally {this.starting=undefined;}
  }
  private async launch(path:string,digest:string):Promise<LocalRunHandle> {
    const compiled=await compile(this.root,path,this.origin);
    const plan='journey' in compiled ? compiled.journey!.plan : compiled.plan;
    if (digest!==plan.planDigest) throw Error('Local run plan changed after review');
    if ('journey' in compiled) {
      const {launchJourney}=await import('./journey-run.js');
      if (this.closed) throw Error('Local run session is closed');
      return this.own(launchJourney(compiled.journey!));
    }
    const spec=compiled.spec!;
    const binary=await installedK6(this.root);
    const dir=await mkdtemp(join(await realpath(tmpdir()),'mp-run-'));
    try {
      if (inside(this.root,dir)) throw Error('Local run requires a private temporary directory outside the workspace');
      const config={...spec,settings:{'artifacts-dir':join(dir,'results'),captureErrorBodies:false},
        modules:{k6:{path:binary,'downloads-disabled':true,'disable-native-api':true}},reporting:[]};
      const configPath=join(dir,'run.json');
      await writeFile(configPath,JSON.stringify(config),{flag:'wx',mode:0o600});
      if (this.closed) throw Error('Local run session is closed');
      const handle:LocalRunHandle={runId:randomUUID(),sessionId:randomUUID(),runnerId:randomUUID(),plan,
        socketPath:join(dir,'control.sock'),token:randomBytes(32).toString('hex'),state:'running',exitCode:null,signal:null};
      await writeFile(leaseMarker(dir,handle.token),'',{flag:'wx',mode:0o600});
      if (this.closed) throw Error('Local run session is closed');
      const child=spawn(process.execPath,[CLI,'-n','--quiet',configPath],{cwd:dir,stdio:['ignore','ignore','ignore','ipc'],detached:true,
        env:{PATH:safeSystemPath,HOME:dir,TMPDIR:dir,XDG_CONFIG_HOME:dir,XDG_CACHE_HOME:dir,LANG:'C',
          K6_MAX_REDIRECTS:'0',K6_NO_USAGE_REPORT:'true',K6_DISCARD_RESPONSE_BODIES:'true',
          MINIPERF_CONTROL_SOCKET:handle.socketPath,MINIPERF_CONTROL_TOKEN:handle.token,MINIPERF_CONTROL_RUN_ID:handle.runId,
          MINIPERF_CONTROL_SESSION_ID:handle.sessionId,MAXOPERF_RUNNER_ID:handle.runnerId,...childUsageEnv()}});
      const groupSignal=(signal:NodeJS.Signals)=>{
        if (!child.pid) return;
        try {process.kill(-child.pid,signal);} catch (err) {if ((err as NodeJS.ErrnoException).code!=='ESRCH') throw err;}
      };
      let force:NodeJS.Timeout|undefined;
      const stop=()=>{
        if (force || handle.state!=='running') return;
        groupSignal('SIGINT');
        force=setTimeout(()=>groupSignal('SIGKILL'),1500);
        force.unref();
      };
      const deadline=setTimeout(stop,plan.limits.timeoutMs);
      deadline.unref();
      const done=new Promise<void>((complete,reject)=>{
        child.once('close',(code,signal)=>{
          clearTimeout(deadline);
          if (force) clearTimeout(force);
          groupSignal('SIGKILL'); // A failed or interrupted CLI can leave native descendants.
          handle.exitCode=code;handle.signal=signal;handle.state='exited'; // Before cleanup, so cancel/close/get never see a finished run as running.
          // The run is over whether or not cleanup succeeds; a cleanup failure still rejects `done` for cancel and close.
          rm(dir,{recursive:true,force:true,maxRetries:3,retryDelay:50}).then(complete,reject);
        });
      });
      done.catch(()=>{}); // Nobody awaits `done` during a normal run; a cleanup failure must not crash the host process.
      const spawned=new Promise<void>((ok,fail)=>{child.once('spawn',ok);child.once('error',fail);});
      this.own({handle,stop,done});
      try {await spawned;} catch(err) {await done;this.runs.delete(handle.runId);throw err;}
      return handle;
    } catch(err) {await rm(dir,{recursive:true,force:true});throw err;}
  }
  private own(run:OwnedRun) {
    if (this.runs.size>=16) this.runs.delete(this.runs.keys().next().value!);
    this.runs.set(run.handle.runId,run);
    return run.handle;
  }
  async cancel(runId:string) {
    const run=this.runs.get(this.get(runId).runId)!;
    run.stop();await run.done;
    return run.handle;
  }
  async close() {
    this.closed=true;
    await this.starting?.catch(()=>{});
    for (const run of this.runs.values()) run.stop();
    await Promise.all([...this.runs.values()].map(run=>run.done));
    this.runs.clear();
  }
}
