import {createHash,randomBytes} from 'node:crypto';
import {existsSync,readFileSync,writeSync} from 'node:fs';
import {mkdir} from 'node:fs/promises';
import {basename,dirname,extname,resolve} from 'node:path';
import {createInterface} from 'node:readline/promises';
import {isDeepStrictEqual} from 'node:util';
import {connect,select,type Session} from '../services/maxoperf-provider.js';
import {headerSafe} from '../services/provider.js';
import {openJourneyLines,inspectFrozenPlan} from './api.js';
import {changes,cloudDestination,cloudProjectDestination,cloudTarget,bindingLines,manifest} from './cloud.js';
import {loadManagedReview,loadPublicEnv,loadSecretRefs,loadTunnelRefs,managedJourneys,optionSummary,placementFor,
  publicWarning,reviewedOptions,reviewJson,type ManagedReview} from './cloud-run.js';
import {projectKind} from './dispatch.js';
import {journeyBundle} from './exchange.js';
import {shellQuote} from './failures.js';
import {browserConfiguration,countSteps,readProject,type Project} from './project.js';
import {onTerminal} from './provider-defaults.js';
import {publish} from './starter.js';
import {profileValues} from './variables.js';
import {miniperf} from '../command.js';

export type FileOptions={
  origin?:string; account?:string; project?:string; name?:string; region?:string; workers?:string; seconds?:string;
  'public-env'?:string; 'secret-refs'?:string; 'tunnel-refs'?:string; base?:string; key?:string; 'token-env'?:string;
  json?:boolean; apply?:boolean; confirm?:string; 'authorize-load'?:boolean;
};
const defaultOrigin='https://app.maxoperf.com';
const keyPattern=/^[A-Za-z0-9_-]{8,128}$/;
const nothing='Nothing was uploaded or started.';

/** Every line is printed through here: no name, message or value can steer or reorder the terminal. */
const text=(lines:string|string[])=>[lines].flat()
  .map(line=>line.replace(/[\x00-\x1f\x7f-\x9f\u061c\u200e\u200f\u2028-\u202e\u2066-\u2069]/g,'')).join('\n');

/** A refusal with its own exit code. The lines are what the user reads. */
class Stop extends Error{constructor(lines:string|string[],readonly code=1){super(text(lines));}}
const status=(error:unknown)=>(error as {status?:number}).status;
const short=(revision:string)=>revision==='new'?revision:revision.slice(0,4)+'…';
const count=(n:number,noun:string)=>n+' '+noun+(n===1?'':'s');

/** The printed command: the file and every option that the hash covers. */
function command(file:string,v:FileOptions,region:string|undefined,more:string[]=[]){
  const given=(['workers','seconds','name','public-env','secret-refs','tunnel-refs','account','project','origin','token-env'] as const)
    .flatMap(key=>v[key]===undefined?[]:['--'+key,v[key]!]);
  // The start may be several words: it stays unquoted.
  return [miniperf,...['cloud','run',file,...(region?['--region',region]:[]),...given,...more,...(v.json?['--json']:[])]
    .map(shellQuote)].join(' ');
}

const savedPath=(key:string)=>'.miniperf/cloud/'+key+'.json';

/** `status` or `cancel` with the saved review of this key. */
const follow=(v:FileOptions,key:string,action:string,...more:string[])=>[miniperf,...['cloud',action,savedPath(key),'--key',key,...more,
  ...(['origin','token-env'] as const).flatMap(name=>v[name]===undefined?[]:['--'+name,v[name]!])].map(shellQuote)].join(' ');

/** What a refusal may claim. With a key given, an earlier call may have started the run. */
const untouched=(v:FileOptions)=>v.key===undefined?[nothing]:!existsSync(savedPath(v.key))?
  ['This call uploaded and started nothing. This folder has no record of a start with this key. If you used the key in another folder, run the status command there.']:
  ['This call uploaded and started nothing, but an earlier attempt with this key may have started. Check it:','  '+follow(v,v.key,'status')];

function changedSince(path:string,v:FileOptions,region:string){
  const changed='Something changed since the review. ',again='Review it again: '+command(path,v,region);
  if(v.key===undefined)return [changed+nothing+' '+again];
  const [claim,...status]=untouched(v);
  return [changed+claim,...status,again];
}

/** `target` lines, and the first literal address that only this machine can reach.
 * Config, variables and public values are filled in, so only what stays open reads `set by`. */
function targets({project,plans}:Project,publicEnv:Record<string,string>={}){
  const found=new Set<string>();
  let local:string|undefined;
  const config=profileValues(project).raw;
  for(const plan of plans){
    const variables={...project.variables as object,...plan.scenario.variables as object} as Record<string,unknown>;
    const scope:Record<string,unknown>={...variables,config,env:publicEnv};
    // A name that a step writes may hold another value than the written default.
    const saved=new Set<string>();
    (function collect(node:unknown){
      if(!node||typeof node!=='object')return;
      for(const [key,value] of Object.entries(node)){
        const names=key==='save'||key==='as'?[value]:key==='write'&&Array.isArray(value)?value:
          /^extract/.test(key)&&value&&typeof value==='object'?Object.keys(value):[];
        for(const name of names)if(typeof name==='string')saved.add(name.split('.')[0]!);
        collect(value);
      }
    })([plan.steps,project.hooks,plan.scenario.hooks]);
    const lookup=(name:string)=>name.split('.').reduce<unknown>((value,part)=>
      value&&typeof value==='object'&&Object.hasOwn(value,part)?(value as Record<string,unknown>)[part]:undefined,scope);
    const rewritten=new Set<string>();
    const fill=(value:string,depth=0):string=>value.replace(/\$\$\{|\$\{([^{}]*)\}/g,(all,name:string|undefined)=>{
      if(name===undefined||depth>8)return all;
      const known=lookup(name);
      if(typeof known!=='string'&&typeof known!=='number')return all;
      const root=name.split('.')[0]!;
      if(root!=='config'&&root!=='env'&&saved.has(root))rewritten.add(name);
      return fill(String(known),depth+1);
    });
    const from=(reference:string)=>{
      const root=reference.slice(2,-1).split('.')[0]!;
      return root==='secret'?'a secret':root==='tunnel'?'a tunnel':root==='data'?'a dataset':
        saved.has(root)?'saved by a step':'known only during the run';
    };
    const add=(written:unknown)=>{
      if(typeof written!=='string')return;
      const value=fill(written);
      // A referenced port leaves a literal host, which still counts.
      const url=URL.parse(value.trim().replace(/:\$\{[^}]*\}/g,':1').replace(/\$\{[^}]*\}/g,'ref.invalid'));
      if(url&&/^(?:(?:[^.]+\.)*localhost\.?|\[::1?\]|\[::ffff:7f[0-9a-f:]+\]|0\.0\.0\.0|127(?:\.\d+){3})$/i.test(url.hostname))
        local??=/^\s*[a-z]+:\/\/[^/?#]*/i.exec(value)?.[0].trim().replace(/\/\/.*@/,'//')??url.origin;
      const reference=/^\s*(?:[a-z]+:\/\/[^/?#]*?)?(\$\{[^}]*\})/i.exec(value)?.[1];
      if(reference)found.add('set by '+reference+' ('+from(reference)+')');
      else if(url?.host)found.add(url.origin);
      for(const name of rewritten)found.add('set by ${'+name+'} (saved by a step)');
      rewritten.clear();
    };
    const address=(value:unknown)=>add(typeof value==='string'?value:(value as {url?:unknown}|undefined)?.url);
    add(project.baseURL);
    add(browserConfiguration(project,plan.scenario).options.baseURL);
    countSteps(plan.steps,row=>{
      for(const key of ['request','go','websocket','grpc','refresh'])address(row[key]);
      address((row.waitFor as {refresh?:unknown}|undefined)?.refresh);
      if(row.action==='go')add(row.url);
    },plan.name);
  }
  return {list:[...found],local};
}

const criteriaText=(project:Project['project'])=>((project.reporting??[]) as {criteria:(string|Record<string,unknown>)[]}[])
  .flatMap(entry=>entry.criteria).map(rule=>typeof rule==='string'?rule:
    [rule.subject,rule.label&&'of '+rule.label,rule.condition,rule.threshold].filter(Boolean).join(' '));

/** The revision of the files as they are now, or nothing when they cannot be bundled. */
function revisionOf(file:string){
  try{return journeyBundle(file).summary.revision;}catch{return;}
}

/** Everything that the file and the options say, before any request. */
async function readJourney(path:string,v:FileOptions){
  const file=resolve(path),shown=basename(file);
  const source=readFileSync(file,'utf8');
  if(projectKind(source)==='workload')
    throw new Stop(shown+' is a workload file. cloud run takes journey files. For a workload use: '+miniperf+' cloud push, then '+miniperf+' cloud register',2);
  // Planning, targets and upload read the files one after another. They must all see the same ones.
  const before=revisionOf(file);
  let project:Project|undefined,refused=false;
  try{project=readProject(file);refused=project.problems.some(problem=>problem.severity==='error');}
  catch{refused=true;}
  if(refused){
    const {checkCommand}=await import('../editor/cli.js');
    if(await checkCommand([file,...(v.json?['--json']:[])]))throw new Stop('');
  }
  // `check` may accept what planning refuses: the reason of planning is then all there is.
  const bundle=project??readProject(file);
  if(refused)throw new Stop(bundle.problems.filter(problem=>problem.severity==='error').map(problem=>shown+':'+problem.line+' '+problem.message));
  const runtime='Runtime AI needs its own review: '+miniperf+' cloud register --help';
  // A question that the lock answers is a rule and needs no AI. Questions without a rule stop below, as live ones.
  if(bundle.plans.some(plan=>plan.resolution.some(row=>row.mode==='runtime')))throw new Stop(runtime,2);
  const publicEnv=await refs(v['public-env'],loadPublicEnv);
  const {list:addresses,local}=targets(bundle,publicEnv);
  if(local)throw new Stop(shown+' targets '+local+', which MaxoPerf cannot reach. Use a public address, or a tunnel: ${tunnel.NAME} in the file and --tunnel-refs.',2);
  const open=await openJourneyLines(file,{signal:AbortSignal.timeout(30000)});
  if(open.length)throw new Stop([...open.map(row=>row.file+(row.line?':'+row.line:'')+' "'+row.text+'" is not compiled.'),
    'Compile first: '+miniperf+' compile '+shellQuote(path)]);
  const plan=await inspectFrozenPlan(file,AbortSignal.timeout(30000)).catch(error=>{
    const {message}=error as Error;
    throw new Stop([...message.split('\n'),...(/frozen/.test(message)?['Compile first: '+miniperf+' compile '+shellQuote(path)]:[])]);
  });
  if(plan.executions.some(row=>row.runtime))throw new Stop(runtime,2);
  return {file,shown,bundle,plan,addresses,publicEnv,before,local:journeyBundle(file)};
}

async function refs<T>(path:string|undefined,load:(path:string)=>Promise<T>){
  if(path===undefined)return;
  try{return await load(path);}
  catch(error){throw new Stop((error as Error).message.split('\n'),2);}
}
function whole(value:string|undefined,option:string,max:number){
  if(value===undefined)return;
  if(!/^\d+$/.test(value)||Number(value)<1||Number(value)>max)throw new Stop('Supply --'+option+' from 1 to '+max+'.',2);
  return Number(value);
}

/** Read the file, then the cloud. Writes nothing. */
export async function previewFile(path:string,v:FileOptions,env=process.env){
  const read=await readJourney(path,v);
  const {file,shown,plan,local}=read;
  const tokenEnv=v['token-env']??'MAXOPERF_API_KEY';
  const origin=cloudProjectDestination({origin:v.origin??(env.MAXOPERF_API_URL||defaultOrigin),account:'a',project:'p','token-env':tokenEnv}).origin;
  const region=v.region??env.MAXOPERF_REGION;
  const token=env[tokenEnv]?.trim();
  const {publicEnv}=read;
  const secretRefs=await refs(v['secret-refs'],loadSecretRefs);
  const tunnelRefs=await refs(v['tunnel-refs'],loadTunnelRefs);
  const durations=plan.executions.map(row=>row.durationMs).filter((ms):ms is number=>ms!==null);
  const longest=durations.length?Math.ceil(Math.max(...durations)/1000):undefined;
  const given=whole(v.seconds,'seconds',86400);
  if(given!==undefined&&durations.length===plan.executions.length)throw new Stop(shown+' already gives the duration.',2);
  if(given!==undefined&&longest!==undefined&&given<longest)
    throw new Stop('--seconds must not be shorter than the longest duration of '+shown+', '+longest+'s.',2);
  const seconds=durations.length===plan.executions.length?longest:given;

  const missing:string[]=[];
  if(!token)missing.push('Set '+tokenEnv+'. Create a key in the console under Settings, API keys.');
  else if(!headerSafe(token))missing.push(tokenEnv+' is not a key: it has spaces, line breaks or other characters. Copy it again.');
  if(!region)missing.push('Choose a region with --region or MAXOPERF_REGION, for example us-east-1.');
  else if(!/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/.test(region))missing.push('Regions look like us-east-1 or eu-west-1. Choose another with --region.');
  if(seconds===undefined)missing.push(shown+' has no duration. Give a time limit that also covers the start of the machine: --seconds 600');
  const bound=(names:string[],refs:object|undefined,kind:string,need:string)=>{
    for(const name of names)if(!refs||!Object.hasOwn(refs,name))missing.push(shown+' uses '+kind+' '+name+'. '+need);
  };
  bound(local.summary.bindings.env,publicEnv,'public value','Give it with --public-env FILE.');
  bound(local.summary.bindings.secret,secretRefs,'secret','Give its MaxoPerf secret ID with --secret-refs FILE.');
  bound([...new Set(plan.executions.flatMap(row=>row.tunnels))],tunnelRefs,'tunnel','Give its MaxoPerf tunnel with --tunnel-refs FILE.');
  if(missing.length)throw new Stop(missing,2);
  if(seconds!>86400)throw new Stop('MaxoPerf runs last at most 86400 seconds.',2);

  const users=plan.users;
  const workers=whole(v.workers,'workers',10000)??1;
  if(workers>plan.maxWorkers){
    if(plan.maxWorkers===1)throw new Stop(shown+' can use 1 worker'+(read.bundle.criteria?', because it has failure criteria.':'.'),2);
    throw new Stop('Use at most '+plan.maxWorkers+' workers for '+users+' users.',2);
  }

  // Account and project come from the key, over the chosen origin only.
  const id=(row:Record<string,unknown>)=>String(row.id??row.projectId??row.workspaceId);
  let session:Session,projects:Record<string,unknown>[];
  try{
    session=await connect({account:v.account},()=>{},undefined,{MAXOPERF_API_KEY:token,MAXOPERF_API_URL:origin,
      MAXOPERF_ACCOUNT_ID:env.MAXOPERF_ACCOUNT_ID,MAXOPERF_CONSOLE_URL:env.MAXOPERF_CONSOLE_URL});
    const workspace=env.MAXOPERF_WORKSPACE_ID?select((await session.call('/v1/workspaces')).workspaces,env.MAXOPERF_WORKSPACE_ID,'workspace'):undefined;
    projects=(await session.call('/v1/projects'+(workspace?'?workspaceId='+encodeURIComponent(id(workspace)):''))).projects as Record<string,unknown>[];
    if(!Array.isArray(projects))throw Error('MaxoPerf returned an invalid list');
  }catch(error){
    if([401,403].includes(status(error)!))throw new Stop('Access denied. Check the key in '+tokenEnv+'.');
    throw new Stop([...untouched(v),(error as Error).message.replace('with the account setting','with --account')]);
  }
  const account=session.client.accountId;
  const accountName=await session.call('/v1/accounts').then(data=>String(select(data.accounts,account,'account').name??''),()=>'');
  const selector=v.project??(env.MAXOPERF_PROJECT_ID||undefined);
  if(!projects.length)throw new Stop('This key sees no project'+(env.MAXOPERF_WORKSPACE_ID?' in workspace '+env.MAXOPERF_WORKSPACE_ID:'')+'. Create one in the console, or use another key.',2);
  if(selector===undefined&&projects.length>1)throw new Stop(['Choose a project with --project or MAXOPERF_PROJECT_ID:',
    ...projects.map(row=>'  '+String(row.name)+' ('+id(row)+')')],2);
  let chosen=projects[0]!;
  // An ID or an exact name, and only when it names one project.
  if(selector!==undefined)try{chosen=select(projects,selector,'project');}
    catch(error){throw new Stop((error as Error).message,2);}

  const raw=v.name??(/^miniperf\.ya?ml$/i.test(shown)?basename(dirname(file)):basename(file,extname(file)));
  const name=v.name??(raw.replace(/[^a-zA-Z0-9_-]/g,'-').replace(/^[_-]+/,'').slice(0,80)||'project');
  const scope={...cloudDestination({origin,account,project:id(chosen),name,'token-env':tokenEnv}),'token-env':tokenEnv};
  const cloud=cloudTarget(scope);
  const denied='Access denied for account '+account+', project '+id(chosen)+'. Check the key and its permissions.';
  let remote:Awaited<ReturnType<typeof cloud.read>>;
  try{remote=await cloud.read();}
  catch(error){
    if([401,403].includes(status(error)!))throw new Stop(denied);
    throw new Stop([...untouched(v),(error as Error).message]);
  }
  if(revisionOf(file)!==local.summary.revision||read.before!==local.summary.revision)
    throw new Stop(changedSince(path,v,region!));
  const revision=local.summary.revision,current=remote?.summary.revision??'new',base=v.base??current;
  const browsers=[...new Set(plan.executions.filter(row=>row.browser).flatMap(row=>row.browsers))];
  const placement=placementFor(region!,workers,seconds!);
  const options=reviewedOptions({publicEnv,secretRefs,tunnelRefs});
  return {...read,cloud,scope,tokenEnv,destination:cloud.destination,session,denied,accountName,projectName:String(chosen.name??''),
    remote,revision,current,base,users,browsers,placement,options,region:region!,
    vuHours:users*placement.maxDurationMs/3600000,criteria:criteriaText(read.bundle.project)};
}
type Preview=Awaited<ReturnType<typeof previewFile>>;

const confirmation=(p:Preview,base:string|undefined,key:string)=>createHash('sha256').update(JSON.stringify(
  ['miniperf-run-file-v1',p.destination,p.destination.name,p.revision,base,p.placement,p.options,key])).digest('hex');

function review(p:Preview){
  const {origin,account,project,name}=p.destination;
  const diff=changes(p.remote,p.local);
  const unchanged=p.local.summary.assets.length-diff.added.length-diff.changed.length;
  const named=(label:string,id:string)=>label?label+' ('+id+')':id;
  return ['Cloud run',
    '  account  '+named(p.accountName,account)+' · project '+named(p.projectName,project)+' at '+origin,
    '  target   '+(p.addresses.join(', ')||'none written in the file'),
    ...bindingLines(manifest(p.local)).map(line=>'  '+line),
    '  source   '+name+' · '+(p.current==='new'?'new':p.current===p.revision?'unchanged, revision '+short(p.revision):
      'replaces revision '+short(p.current)+' with '+short(p.revision)),
    '  test     adds a new saved test '+name+'; earlier tests and their schedules stay as they are',
    '  files    '+[...diff.changed.map(f=>f+' changed'),...diff.added.map(f=>f+' added'),...diff.removed.map(f=>f+' removed'),
      ...(unchanged?[unchanged+' unchanged']:[])].join(', '),
    '  load     '+count(p.users,'user')+' · '+count(p.placement.count,'worker')+' in '+p.region+' · up to '+p.placement.maxDurationMs/1000+'s',
    '  type     '+(p.browsers.join(', ')||'HTTP')+' · '+p.vuHours.toFixed(4)+' VU-hours estimated',
    '  failure criteria  '+(p.criteria.join(', ')||'none'),
    ...optionSummary(p.options).map(line=>'  '+line),
    ...(p.browsers.length?['The service may choose larger workers.']:[])];
}
const facts=(p:Preview)=>({account:{id:p.destination.account,name:p.accountName},project:{id:p.destination.project,name:p.projectName},
  target:p.addresses,revision:p.revision,base:p.base,files:changes(p.remote,p.local),users:p.users,placement:p.placement,
  browsers:p.browsers,estimatedVuHours:p.vuHours,criteria:p.criteria,...p.options});

/** No is false. Ctrl+C and end of input are no answer: undefined. */
async function ask(question:string){
  const io=createInterface({input:process.stdin,output:process.stderr,terminal:true});
  const closed=new Promise<undefined>(done=>{io.once('close',()=>done(undefined));io.once('SIGINT',()=>done(undefined));});
  try{const answer=await Promise.race([io.question(question),closed]);return answer!==undefined&&/^y(es)?$/i.test(answer.trim());}
  catch{return false;}
  finally{io.close();}
}

/** The key names one reviewed run. A file for it must say exactly what this review says. */
async function reviewedBefore(p:Preview,v:FileOptions,key:string):Promise<ManagedReview|undefined>{
  const path=savedPath(key);
  if(!existsSync(path))return;
  const saved=await loadManagedReview(path);
  const {test}=saved;
  const {runnerSize:_shown,...shownPlacement}=p.placement,{runnerSize:_saved,...savedPlacement}=test.placement;
  if(!isDeepStrictEqual(saved.destination,p.destination)||test.name!==p.destination.name||test.revision!==p.revision||
     test.users!==p.users||!isDeepStrictEqual([...test.browsers].sort(),[...p.browsers].sort())||
     !isDeepStrictEqual(savedPlacement,shownPlacement)||!isDeepStrictEqual(reviewedOptions(test),p.options))
    throw new Stop(['This key was used for a different run, which may have started. Check that run:','  '+follow(v,key,'status'),
      'To start this one, run again without --key.'],2);
  return saved;
}

/** Upload, register, save the review and start, each with the one key. Never retries. */
async function start(p:Preview,path:string,v:FileOptions,key:string){
  const {cloud,destination}=p;
  const sdk=managedJourneys({...destination,tokenEnv:p.tokenEnv});
  const saved=savedPath(key);
  const confirm=confirmation(p,p.base,key);
  const again=command(path,v,p.region,['--base',p.base,'--key',key,'--apply','--confirm',confirm,'--authorize-load']);
  const next=['Continue with:','  '+again];
  const unconfirmed=['The start was not confirmed. Do not start again before you check:','  '+follow(v,key,'status'),'Then continue with:','  '+again];
  const say=(line:string)=>(v.json?console.error:console.log)(text(line));

  let registered=await reviewedBefore(p,v,key);
  const changed=changedSince(path,v,p.region);
  // With a saved review the upload is over, so a later revision in the cloud does not matter.
  if(!registered&&p.current!==p.base&&p.current!==p.revision)throw new Stop(changed);

  // An earlier call saved the review before it started, so it may have started.
  let earlier=!!registered;
  let stage:'upload'|'register'|'start'='upload';
  let report:((line:string,label?:string)=>void)|undefined;
  const preview=()=>report!(follow(v,key,'cancel'),'Stop (shows a preview first): ');
  const interrupted=()=>{
    // A confirmed start stays confirmed: only the digest of the stop command is missing.
    if(report){preview();process.exit(0);}
    writeSync(2,'\n'+text(stage==='start'?unconfirmed:['Stopped. Continue with:','  '+again])+'\n');
    process.exit(1);
  };
  const fail=(error:unknown):never=>{
    const code=status(error),service=(error as {service?:string}).service;
    const refused=code!==undefined&&code>=400&&code<500&&code!==408;
    const reason=service??(error as Error).message;
    if(code===401||code===403)throw new Stop([p.denied,...next]);
    if(stage==='upload'&&code===409)throw new Stop(changed);
    // A conflict does not say that no run exists. Nor does any refusal of a repeat: the first answer may have been lost.
    if(stage==='start'&&(!refused||code===409||earlier))throw new Stop(unconfirmed);
    if(code===402||code===429)throw new Stop(['Not started: '+reason,...next]);
    const region=refused&&/region/i.test(reason)?['Regions look like us-east-1 or eu-west-1. Choose another with --region.']:[];
    if(stage==='start')throw new Stop(['Not started: '+reason,...region,...next]);
    throw new Stop([stage==='register'?'Uploaded, not started.':'The upload was not confirmed. Nothing was started.',
      reason,...region,...next]);
  };
  process.once('SIGINT',interrupted);
  try{
    if(!registered){
      if(p.current!==p.revision){
        if(revisionOf(p.file)!==p.revision)throw new Stop(changed);
        say('Uploading '+count(p.local.summary.assets.length,'file'));
        // The sequence is required when the revision existed before. The equality with --base protects the approval.
        await cloud.push(p.local,p.base,p.remote?.sequence).catch(async error=>{
          // A second copy of this command may have uploaded the same files first.
          const now=status(error)===409?await cloud.read().catch(()=>undefined):undefined;
          if(now?.summary.revision!==p.revision)fail(error);
        });
      }
      stage='register';
      say('Registering the test');
      const result=await sdk.register({key,revision:p.revision,region:p.region,workers:p.placement.count,
        seconds:p.placement.maxDurationMs/1000,...p.options}).catch(fail);
      const {test}=result;
      const different:string[]=[];
      if(test.users!==p.users)different.push('users '+p.users+' shown, '+test.users+' registered');
      if(!isDeepStrictEqual([...test.browsers].sort(),[...p.browsers].sort()))
        different.push('browsers '+(p.browsers.join(', ')||'none')+' shown, '+(test.browsers.join(', ')||'none')+' registered');
      if(Math.abs(test.estimatedVuHours-p.vuHours)>1e-8)
        different.push('VU-hours '+p.vuHours.toFixed(4)+' shown, '+test.estimatedVuHours.toFixed(4)+' registered');
      if(different.length)throw new Stop(['Uploaded, not started. The service would run a different load:',
        ...different.map(line=>'  '+line),'Update MiniPerf, then review it again:','  '+command(path,v,p.region)]);
      try{
        await mkdir('.miniperf/cloud',{recursive:true,mode:0o700});
        await publish(saved,reviewJson(result));
        registered=result;
      }catch(error){
        // A second copy of this command saved the same review first. Its key starts one run only.
        registered=await reviewedBefore(p,v,key);
        if(!registered)fail(error);
        earlier=true;
      }
    }
    stage='start';
    say('Starting');
    const run=await sdk.launch(registered,{key,confirm:sdk.preview(registered,key).confirm,authorizeLoad:true}).catch(fail);
    const url=p.session.console+'/runs/'+run.runId;
    report=(line,label='Stop:   ')=>{
      // Written at once: Ctrl+C ends the process right after it.
      writeSync(1,text(v.json?JSON.stringify({schemaVersion:'1.0.0',action:'run',apply:true,startsTest:run.startsTest,
        destination,key,...facts(p),testId:registered!.test.testId,runId:run.runId,status:run.status,replayed:run.replayed,url,
        statusCommand:follow(v,key,'status'),cancelCommand:line}):label+line)+'\n');
    };
    if(!v.json)console.log(text([(run.replayed?'Already started. ':'Started. ')+url,'Status: '+follow(v,key,'status')]));
    await sdk.previewCancel(registered,key).then(plan=>report!(follow(v,key,'cancel','--apply','--confirm',plan.confirm)),preview);
    return 0;
  }finally{process.off('SIGINT',interrupted);}
}

export async function runFile(path:string,v:FileOptions):Promise<number>{
  try{
    const approvals=[v.key!==undefined,v.confirm!==undefined,!!v.apply,!!v['authorize-load']];
    const approved=approvals.every(Boolean);
    if(!approved&&approvals.some(Boolean))
      throw new Stop('To start without a question give all of --key, --confirm, --apply and --authorize-load. Run without them to review.',2);
    if(approved&&!keyPattern.test(v.key!))throw new Stop('Supply --key with 8 to 128 letters, digits, underscores or dashes.',2);
    if(v.base!==undefined&&v.base!=='new'&&!/^[a-f0-9]{64}$/.test(v.base))throw new Stop('Pass --base new or --base SHA256.',2);
    const p=await previewFile(path,v);
    if(p.options.publicEnv&&(approved||v.json))console.error(publicWarning);
    if(approved){
      // A saved review for this key decides first, so that a reused key is named as such.
      await reviewedBefore(p,v,v.key!);
      // Without --base no review matches: a fresh reading must not stand in for the reviewed one.
      if(v.base===undefined||v.confirm!==confirmation(p,v.base,v.key!))throw new Stop(changedSince(path,v,p.region));
      return await start(p,path,v,v.key!);
    }
    const key='run-'+randomBytes(12).toString('hex');
    const terminal=onTerminal({json:v.json});
    if(terminal)console.log(text(review(p)));
    // A command with a stale --base could never start.
    if(p.base!==p.current&&p.current!==p.revision)throw new Stop(changedSince(path,v,p.region));
    if(terminal){
      if(!await ask((p.current===p.revision?'Start this paid run?':'Upload these files and start this paid run?')+' [y/N] '))
        throw new Stop(nothing);
      return await start(p,path,v,key);
    }
    const confirm=confirmation(p,p.base,key);
    const next=command(path,v,p.region,['--base',p.base,'--key',key,'--apply','--confirm',confirm,'--authorize-load']);
    if(v.json)console.log(text(JSON.stringify({schemaVersion:'1.0.0',action:'run',apply:false,startsTest:false,
      destination:p.destination,key,confirm,...facts(p),command:next})));
    else console.log(text([...review(p),'Check every target and the paid load. To start, run:',next]));
    return 0;
  }catch(error){
    if(!(error instanceof Stop)){console.error(text((error as Error).message.split('\n')));return 1;}
    if(error.message)console.error(error.message);
    return error.code;
  }
}
