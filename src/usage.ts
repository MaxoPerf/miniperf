import {Resolver} from 'node:dns/promises';
import {accessSync,constants,existsSync,mkdirSync,readFileSync,renameSync,rmSync,statSync,writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {dirname,isAbsolute,join} from 'node:path';
import {parse} from 'yaml';
import {bareName,builtinIds} from './builtin-modules.js';
import {errorCode,knownErrorCodes} from './error-docs.js';
import {detectLook,wrapWords} from './terminal/chart.js';

// One anonymous event when a command ends. Only words from fixed lists leave the machine, never text taken from a file, an address or an error.
const defaultUrl='https://app.maxoperf.com/v1/miniperf/usage';
const pageUrl='https://miniperf.io/library/docs-telemetry.html';
const day=24*60*60*1000;
const startedAt=Date.now();
// Commands delete MAXOPERF_* variables while they run, so the environment is read once, when this file loads.
// Windows names are case-insensitive but a copy is not, so the copy keeps upper-case names there.
export const readEnv=(source:NodeJS.ProcessEnv,platform:string):NodeJS.ProcessEnv=>
  platform==='win32'?Object.fromEntries(Object.entries(source).map(([name,value])=>[name.toUpperCase(),value])):{...source};
const env0=readEnv(process.env,process.platform);
const own=JSON.parse(readFileSync(new URL('../package.json',import.meta.url),'utf8')) as {version:string};

export interface Context{env:NodeJS.ProcessEnv;home:string;version:string;now:number}
export interface Facts{script?:string;executors:Set<string>;browsers:Set<string>;users?:number;compile:boolean;runtime:boolean;cloud:boolean}
export interface State{notice?:boolean;month?:string;failedAt?:number}
export const emptyFacts=():Facts=>({executors:new Set(),browsers:new Set(),compile:false,runtime:false,cloud:false});
const here=():Context=>({env:env0,home:homedir(),version:own.version,now:Date.now()});

/** What a run tells us. Several runs in one process (`ci`) merge: union of the lists, most users, first kind of file. */
export interface Note{script?:string;executors?:string[];browsers?:string[];users?:number;ai?:{compile?:boolean;runtime?:boolean};cloud?:boolean}
export function noteInto(facts:Facts,note:Note){
  facts.script??=note.script;
  for(const name of note.executors??[])facts.executors.add(name);
  for(const name of note.browsers??[])facts.browsers.add(name);
  if(note.users!==undefined&&Number.isFinite(note.users))facts.users=Math.max(facts.users??0,note.users);
  facts.compile||=!!note.ai?.compile;facts.runtime||=!!note.ai?.runtime;facts.cloud||=!!note.cloud;
}
const facts=emptyFacts();
export const noteRun=(note:Note)=>noteInto(facts,note);

let command='',message:string|undefined,json=false,stopped=false,done=false;
/** Remember which command this is. `--help`, `--version` and a bare `miniperf` are not commands. */
export function startUsage(argv:string[],commands:readonly string[]){
  const first=argv[0];
  if(!first||argv.some(arg=>['--help','-help','-h','--version','-version'].includes(arg)))return;
  json=argv.some(arg=>arg==='--json'||arg==='-json');
  command=commands.includes(first)||first==='ai'?first
    :/^[a-z]{3,}$/.test(first)&&!existsSync(first)?'unknown':'run';
}
export const noteStopped=()=>{stopped=true;};
export const noteError=(text:string)=>{message??=text;};

// MINIPERF_USAGE_QUIET carries the parent's CI or MaxoPerf fact to a child that runs with a clean environment.
const isCi=(env:NodeJS.ProcessEnv)=>Boolean(env.CI&&env.CI.toLowerCase()!=='false'||env.TF_BUILD||env.JENKINS_URL||env.TEAMCITY_VERSION)||env.MINIPERF_USAGE_QUIET==='ci';
const managed=(env:NodeJS.ProcessEnv)=>Boolean(env.MAXOPERF_RUN_ID)||env.MINIPERF_USAGE_QUIET==='maxoperf';

/** The settings folder of the saved AI settings. */
export function stateFile(c:Pick<Context,'env'|'home'>){
  if(c.env.MINIPERF_USAGE_PARENT)return c.env.MINIPERF_USAGE_PARENT;
  const base=c.env.XDG_CONFIG_HOME?.trim();
  return join(base&&isAbsolute(base)?base:join(c.home,'.config'),'miniperf','usage.json');
}
export function readState(file:string):State{
  try{const state=JSON.parse(readFileSync(file,'utf8'));return state&&typeof state==='object'&&!Array.isArray(state)?state:{};}
  catch{return {};}
}
export function saveState(file:string,state:State){
  const temp=file+'.'+process.pid+'.tmp';
  try{
    mkdirSync(dirname(file),{recursive:true,mode:0o700});
    writeFileSync(temp,JSON.stringify(state)+'\n',{mode:0o600});
    renameSync(temp,file);
  }catch{try{rmSync(temp,{force:true});}catch{}/* the next command tries again, or stays silent */}
}
function writable(file:string){
  let dir=dirname(file);
  while(!existsSync(dir)){const up=dirname(dir);if(up===dir)return false;dir=up;}
  try{if(!statSync(dir).isDirectory())return false;accessSync(dir,constants.W_OK);if(existsSync(file))accessSync(file,constants.W_OK);return true;}catch{return false;}
}

// Anything that does not clearly mean on turns telemetry off, in the environment and in the personal file.
const off=(value:unknown)=>value!==undefined&&value!==null&&!['','1','true','on','yes','debug'].includes(String(value).toLowerCase());

/** The first reason this machine stays silent, in the order of the rules, or undefined. The text is what `debug` prints. */
export function silence(c:Context):string|undefined{
  const {env}=c;
  if(off(env.MINIPERF_TELEMETRY))return 'MINIPERF_TELEMETRY is off';
  if(env.DO_NOT_TRACK&&env.DO_NOT_TRACK!=='0')return 'DO_NOT_TRACK is set';
  const personal=join(c.home,'.miniperf-rc');
  if(existsSync(personal)){
    try{
      const rc=parse(readFileSync(personal,'utf8'))??{};
      if(typeof rc!=='object'||Array.isArray(rc))throw Error('not a mapping');
      if(off((rc as {telemetry?:unknown}).telemetry))return 'telemetry is false in ~/.miniperf-rc';
    }catch{return '~/.miniperf-rc cannot be read';}
  }
  // Going around the proxy would be wrong, and a tunnel that stalls cannot be stopped: Node gives out its connection only when it is ready.
  if(env.NODE_USE_ENV_PROXY==='1'||/--use[-_]env[-_]proxy/.test([...process.execArgv,env.NODE_OPTIONS].join(' ')))return 'Node.js uses a proxy';
  if(!env.MINIPERF_TELEMETRY_URL){
    if(c.version==='0.1.1')return 'this is a source checkout';
    if(env.MINIPERF_DISABLE_DOWNLOADS)return 'MINIPERF_DISABLE_DOWNLOADS is set';
    if(managed(env))return 'MaxoPerf runs this worker';
  }
  const file=stateFile(c),failed=readState(file).failedAt;
  if(typeof failed==='number'&&c.now-failed<day)return 'the last attempt failed less than 24 hours ago';
  if(!isCi(env)&&!managed(env)&&!writable(file))return 'the settings folder cannot be written';
}

const bucket=(value:number|undefined,rows:[number,string][],last:string)=>rows.find(([limit])=>value!==undefined&&value<limit)?.[1]??last;
const extra=['journey','http','k6-browser'];
const known=new Set<string>([...builtinIds.executors,...extra]);
const engines=['chromium','chrome','edge','firefox','webkit'];
const list=(values:Iterable<string>,limit:number)=>[...new Set(values)].sort().slice(0,limit);

export interface Ending{command:string;facts:Facts;exitCode:number;message?:string;stopped:boolean;ms:number}
/** The event as a command would send it now. */
export function buildEvent(c:Context,end:Ending,state:State){
  const {env}=c,ci=isCi(env),quiet=ci||managed(env),run=end.facts,cloud=run.cloud;
  const code=end.message===undefined?undefined:errorCode(end.message);
  const month=new Date(c.now).toISOString().slice(0,7);
  const users=run.users;
  return {version:c.version,os:['linux','darwin','win32'].includes(process.platform)?process.platform:'other',
    arch:['x64','arm64'].includes(process.arch)?process.arch:'other',node:Number(process.versions.node.split('.')[0]),
    source:managed(env)?'maxoperf':'local',ci,
    startedBy:env.MINIPERF_USAGE_PARENT?'assistant':process.stdout.isTTY?'terminal':'program',
    command:cloud?'cloud':end.command,
    script:cloud?'none':run.script??'none',
    executors:cloud?[]:list([...run.executors].map(name=>{const bare=String(bareName(name));return known.has(bare)?bare:'custom';}),16),
    browsers:cloud?[]:list([...run.browsers].map(name=>engines.includes(name)?name:'other'),6),
    ai:cloud?'none':run.compile&&run.runtime?'both':run.compile?'compile':run.runtime?'runtime':'none',
    users:cloud||users===undefined||users<1?'unknown':bucket(users,[[2,'1'],[11,'2-10'],[51,'11-50'],[101,'51-100'],[501,'101-500'],[1001,'501-1000']],'1001+'),
    duration:bucket(end.ms,[[10_000,'<10s'],[60_000,'10-60s'],[300_000,'1-5m'],[900_000,'5-15m'],[3_600_000,'15-60m']],'60m+'),
    result:end.stopped?'stopped':end.exitCode===0?'passed':end.exitCode===3?'criteria_failed':end.exitCode===2?'usage_error':'error',
    error:code===undefined?null:knownErrorCodes.has(code)?code:'other',
    firstRun:quiet?false:!state.month,firstThisMonth:quiet?false:state.month!==month};
}

/** What a child process must be given so that it neither ignores an opt-out nor counts as a new install. */
export function childUsageEnv():Record<string,string>{
  const c=here();
  const quiet=isCi(env0)?'ci':managed(env0)?'maxoperf':undefined;
  return silence(c)!==undefined?{MINIPERF_TELEMETRY:'0'}
    :{MINIPERF_USAGE_PARENT:stateFile(c),...(quiet&&{MINIPERF_USAGE_QUIET:quiet}),...(env0.MINIPERF_TELEMETRY?.toLowerCase()==='debug'&&{MINIPERF_TELEMETRY:'debug'}),...(env0.MINIPERF_TELEMETRY_URL&&{MINIPERF_TELEMETRY_URL:env0.MINIPERF_TELEMETRY_URL})};
}

/** Called once at the end of a command. Never throws, never prints an error, takes at most a second. */
export async function sendUsage(exitCode:number){
  if(done||!command)return;
  done=true;
  try{
    const c=here(),reason=silence(c),file=stateFile(c),state=readState(file);
    const event=buildEvent(c,{command,facts,exitCode,message,stopped,ms:Date.now()-startedAt},state);
    if(env0.MINIPERF_TELEMETRY?.toLowerCase()==='debug'){
      process.stderr.write('miniperf usage data: '+(reason?'not sent, '+reason:JSON.stringify(event))+'\n');
      return;
    }
    if(reason)return;
    const quiet=event.ci||event.source==='maxoperf';
    if(!quiet&&!state.notice&&process.stderr.isTTY&&!json){
      const dim=detectLook(process.stderr).color,rows=['MiniPerf sends anonymous usage data. Turn it off with MINIPERF_TELEMETRY=0',pageUrl];
      process.stderr.write(wrapWords(rows.join('\n'),Math.max(40,process.stderr.columns||80)).map(row=>dim?'\x1b[2m'+row+'\x1b[22m':row).join('\n')+'\n');
      state.notice=true;saveState(file,state);
    }
    let sent=false;
    try{
      const target=env0.MINIPERF_TELEMETRY_URL||defaultUrl,{hostname,protocol}=new URL(target);
      const {request}=await import(protocol==='https:'?'node:https':'node:http') as typeof import('node:http');
      const signal=AbortSignal.timeout(1000);
      // The lookup of a request cannot be cancelled, and Node waits for it even in process.exit: a name server that never answers would hold
      // the command for ten seconds. This one can be cancelled. Any answer, also an error, means that the name server works.
      if(!/^[\d.]+$|^\[/.test(hostname)){
        const names=new Resolver();
        signal.addEventListener('abort',()=>names.cancel());
        await Promise.allSettled([names.resolve4(hostname),names.resolve6(hostname)]);
        signal.throwIfAborted();
      }
      // Not fetch: a connection that fetch is still opening outlives the signal by ten seconds, for example behind a firewall that drops
      // every packet. This request closes its socket with the signal, whatever it is waiting for. It follows no redirect.
      const status=await new Promise<number>((done,failed)=>{
        signal.addEventListener('abort',failed);
        request(target,{method:'POST',agent:false,signal,headers:{'content-type':'application/json','user-agent':'miniperf'}},response=>{
          done(response.statusCode??0);response.destroy();
        }).on('error',failed).on('close',failed).end(JSON.stringify(event));
      });
      sent=status>=200&&status<300;
    }catch{/* the pause below is the answer */}
    // Another command may have saved since the start: merge into what is on disk now.
    const next:State={...readState(file),...(state.notice&&{notice:true})};
    if(sent){delete next.failedAt;if(!quiet)next.month=new Date(c.now).toISOString().slice(0,7);}
    else next.failedAt=Date.now();
    saveState(file,next);
  }catch{/* usage data never changes what the command did */}
}
