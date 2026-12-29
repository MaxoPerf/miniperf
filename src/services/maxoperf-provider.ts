/** `maxoperf` reporting and `cloud` provisioning on the public MaxoPerf API. */
import {fetch} from '../fetch.js';
import {createHash,randomUUID} from 'node:crypto';
import {realpath} from 'node:fs/promises';
import {basename,extname} from 'node:path';
import {stringify} from 'yaml';
import type {LifecycleInstance,Reporter} from '@maxoperf/miniperf-sdk';
import type {ResultAggregator} from '../results.js';
import {failedTransactions} from './failed-transactions.js';
import {anonymousLimits,localReportSource,receiverLimits} from '../journey/local-report.js';
import {liveResults} from './maxoperf-live.js';
import {collectEvidence,noSourceRevision,uploadAnonymous,webUrl} from './maxoperf-reports.js';
import {durationMs,isObject,mapping} from '../plan.js';
import {CriteriaExit} from '../run-criteria.js';
import {cloudOptions} from '../workload-keys.js';
import {collect,replacePaths,type CloudWorkload} from './cloud-assets.js';
import {builtinClass,builtinClassNames} from '../builtin-modules.js';
import {badKey,headerSafe,HostedClient,HostedError} from './provider.js';
import {extractWorkspaceApm,isSavedCriterion,isSavedReference} from '../workspace-apm.js';
import {miniperf} from '../command.js';

type Row=Record<string,unknown>;
export interface CloudFinalReport {
  aggregate:unknown;
  errors:unknown;
  reportUrl:string;
}
type Output=(message:string)=>void;
// The run log masks URL paths; result links the user asked for go to the console unmasked.
const link:Output=message=>{process.stdout.write(message+'\n');};
const defaultOrigin='https://app.maxoperf.com';
const engines=['ab','apiritif','external','gatling','grinder','jmeter','junit','k6','locust','molotov','mocha','pbench','playwright','robot','scalable','selenium','siege','testng','tsung','vegeta','wdio'];
const list=(v:unknown)=>Array.isArray(v)?v:v===undefined||v===null?[]:[v];
const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const clean=(value:unknown)=>String(value??'').replace(/[\x00-\x1f\x7f-\x9f]/g,' ');

const hostOf=(value:unknown)=>typeof value==='string'&&URL.canParse(value)?new URL(value).hostname:'';
/** Names that usually hold a credential, plus everything MaxoPerf reads for itself. */
const credentialName=/^MAXOPERF_|TOKEN|SECRET|CREDENTIAL|COOKIE|PASS(WORD|WD|PHRASE)|(PASS|PWD|AUTH|AUTHORIZATION|KEYS?)(?![A-Z])|(API|ACCESS|KEY)_?ID(?![A-Z])|(^|[^A-Z])PAT(?![A-Z])/i;
const isCredential=(name:string)=>credentialName.test(name.replace(/([a-z0-9])([A-Z])/g,'$1_$2'));
const under=(host:string,domain:string)=>host===domain||host.endsWith('.'+domain);
/** An address for another service is never contacted, so it never receives a MaxoPerf key. */
function foreignAddress(settings:Row,env=process.env) {
  const {address}=settings;
  return address!==undefined&&!under(hostOf(address),'maxoperf.com')&&address!==env.MAXOPERF_API_URL;
}

// Settings that change what happens remotely and have no MaxoPerf counterpart.
const rejected=['dedicated-ips','send-report-email','cloud-mode','happysocks-address',
  'send-monitoring','send-concurrency-metric','session-id','master-id','calibration-id','calibration-step-id','signature'];
// Client pacing and UI knobs: the run is unaffected, so say so and continue.
const inert=['send-interval','log-buffer-size','artifact-upload-size-limit','browser-open','data-address','test-type'];
const known=['class','module','run-at','address','token','timeout','account','workspace','project','test','test-id',
  'check-interval','default-location','detach','prepare-only','dump-locations','launch-existing-test','delete-test-files',
  'public-report','report-name','generate-failed-transactions','send-data','upload-artifacts','live','upload-evidence'];
// Read by the `maxoperf` provisioner (`provisionerFromSettings`), not by the reporter.
const provisionerKeys=['assets','api-origin','load-profile','location-plan','private-datacenter-id','project-id','workspace-id','test-id','name','engine-kind'];
const builtinNames=new Set([...Object.values(builtinClassNames),'final_stats','remote-jmeter','maxoperf','maxoperf_aggregate_ldjson']);
const identifying=['token','test','project','report-name','public-report'];
/** A section of an existing file under a name this build does not know, holding only upload and cloud settings. */
function isHostedSection(name:string,value:unknown):boolean {
  if(builtinNames.has(name)||name.includes(':')||!isObject(value)) return false;
  if(value.class!==undefined&&builtinClass(String(value.class))!=='maxoperf') return false;
  const keys=Object.keys(cloudOptions(value));
  return keys.some(key=>identifying.includes(key))&&keys.every(key=>known.includes(key)||inert.includes(key)||rejected.includes(key));
}
/** Settings for `names`, over any recognised existing section, over the shared keys of `modules.maxoperf`. */
export function hostedSettings(modules:Row,names:string[]):Row {
  const own=cloudOptions(mapping(modules.maxoperf,'modules.maxoperf'));
  for(const key of Object.keys(own)) if(![...known,...inert,...rejected,...provisionerKeys].includes(key)) throw Error(`Setting ${key} is not supported with MaxoPerf. Remove it to continue.`);
  // The same section also configures the `maxoperf` provisioner, whose other keys do not apply here.
  const shared=Object.fromEntries(Object.entries(own).filter(([key])=>known.includes(key)&&key!=='class'));
  const found=Object.entries(modules).filter(([name,value])=>isHostedSection(name,value)).map(([name])=>name);
  return Object.assign({},...[...found,...names.filter(name=>name!=='maxoperf')].map(name=>cloudOptions(mapping(modules[name],`modules.${name}`))),shared);
}

function validate(settings:Row,output:Output) {
  for(const [key,value] of Object.entries(settings)) {
    if(value===undefined||value===null||value===false&&key!=='send-data') continue;
    if(inert.includes(key)) {if(value!=='none') output(`MaxoPerf: ${key} has no effect.`);continue;}
    if(rejected.includes(key)||!known.includes(key)) throw Error(`Setting ${key} is not supported with MaxoPerf. Remove it to continue.`);
  }
  if(foreignAddress(settings)) output('MaxoPerf: address is ignored. Set MAXOPERF_API_URL to use another API origin.');
}

function origin(value:string) {
  const url=new URL(value);
  if(url.username||url.password||url.search||url.hash||url.protocol!=='https:'&&!(url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))) throw Error('MaxoPerf origin must use HTTPS or loopback HTTP');
  return url.href.replace(/\/$/,'');
}
export function hasApiKey(settings:Row,env=process.env):boolean {
  return Boolean(env.MAXOPERF_API_KEY)||typeof settings.token==='string'&&settings.token.startsWith('mpak_');
}
/** `undefined` means the caller configured no credential at all. */
function apiKey(settings:Row,output:Output,env=process.env):string|undefined {
  const configured=settings.token;
  if(typeof configured==='string'&&configured.startsWith('mpak_')) return configured;
  if(env.MAXOPERF_API_KEY) {
    if(configured) output('MaxoPerf: the configured token is not a MaxoPerf API key and is ignored; using MAXOPERF_API_KEY.');
    return env.MAXOPERF_API_KEY;
  }
  if(configured) throw Error('The configured token is not a MaxoPerf API key. Create a key in MaxoPerf and set MAXOPERF_API_KEY.');
}
function requiredKey(settings:Row,output:Output,env=process.env) {
  const key=apiKey(settings,output,env)?.trim();
  if(!key) throw Error('MaxoPerf cloud has no anonymous access. Create an API key and set MAXOPERF_API_KEY or the module token.');
  if(!headerSafe(key)) throw Error(badKey);
  return key;
}
function endpoints(settings:Row,env=process.env) {
  const address=foreignAddress(settings,env)?undefined:settings.address;
  const api=origin(String(address??env.MAXOPERF_API_URL??defaultOrigin));
  const timeoutMs=Math.ceil(durationMs(settings.timeout??30));
  if(timeoutMs<1||timeoutMs>2147483647) throw Error('Provider timeout must be between 1 ms and 2147483647 ms');
  return {api,timeoutMs,console:origin(env.MAXOPERF_CONSOLE_URL??(address||env.MAXOPERF_API_URL?api:defaultOrigin))};
}

export interface Session {client:HostedClient; api:string; console:string; token:string; signal?:AbortSignal;
  call(path:string,method?:string,body?:unknown,headers?:Record<string,string>,signal?:AbortSignal):Promise<Row>}
export async function connect(settings:Row,output:Output,signal?:AbortSignal,env=process.env):Promise<Session> {
  const token=requiredKey(settings,output,env);
  const {api,timeoutMs,console:consoleOrigin}=endpoints(settings,env);
  const failure=(path:string,error:unknown)=>error instanceof HostedError
    ? new HostedError(error.status,`MaxoPerf request failed (${error.status}) at ${path.split('?')[0]}${[401,403].includes(error.status)?'. Check the API key, account and permissions.':''}`)
    : Error(`MaxoPerf request failed at ${path.split('?')[0]}`);
  let account=String(settings.account??env.MAXOPERF_ACCOUNT_ID??'');
  if(!/^acn-[a-f0-9]{10}$/.test(account)) {
    const get=async(path:string)=>{
      const response=await fetch(api+path,{headers:{Authorization:'Bearer '+token},redirect:'error',signal:AbortSignal.timeout(timeoutMs)});
      if(!response.ok) throw failure(path,new HostedError(response.status,''));
      return mapping(await response.json(),path);
    };
    // An API key belongs to one account. Servers without that field list the accounts instead.
    const own=account?undefined:await get('/v1/me').then(me=>isObject(me.apiKey)?me.apiKey.accountId:undefined,
      error=>{if(error instanceof HostedError&&error.status===404) return undefined;throw error;});
    account=typeof own==='string'&&/^acn-[a-f0-9]{10}$/.test(own)?own
      :String(select((await get('/v1/accounts')).accounts,account||undefined,'account').id);
  }
  const client=new HostedClient({apiOrigin:api,apiKey:token,accountId:account});
  return {client,api,token,signal,console:consoleOrigin,
    async call(path,method='GET',body,headers,override) {
      const limit=AbortSignal.timeout(timeoutMs),abort=override??signal;
      try {
        return await client.request(path,{method,signal:abort?AbortSignal.any([abort,limit]):limit,
          ...(body===undefined?{}:{body:JSON.stringify(body),headers:{'Content-Type':'application/json',...headers}})}) as Row;
      } catch(error) {abort?.throwIfAborted();throw failure(path,error);}
    }};
}
const rowId=(row:Row)=>String(row.id??row.testId??row.projectId??row.workspaceId??'');
const rowsOf=(value:unknown):Row[]=>Array.isArray(value)&&value.every(isObject)?value as Row[]:(()=>{throw Error('MaxoPerf returned an invalid list');})();
/** Match an ID or exact name; with no selector only an unambiguous choice is taken. */
export function select(value:unknown,selector:unknown,kind:string):Row {
  const items=rowsOf(value);
  const matches=selector===undefined?items:items.filter(row=>rowId(row)===String(selector)||row.name===String(selector));
  if(matches.length===1) return matches[0]!;
  const names=items.map(row=>`${clean(row.name)} (${rowId(row)})`).join(', ')||'none';
  throw Error(selector===undefined?`Choose a MaxoPerf ${kind} with the ${kind} setting. Visible: ${names}`
    :`${matches.length?'Ambiguous':'No matching'} MaxoPerf ${kind} "${clean(selector)}". Visible: ${names}`);
}
async function resolveProject(session:Session,settings:Row,create:boolean) {
  const selector=settings.project??process.env.MAXOPERF_PROJECT_ID;
  const chosen=settings.workspace??process.env.MAXOPERF_WORKSPACE_ID;
  const known=chosen===undefined?[]:rowsOf((await session.call('/v1/workspaces')).workspaces);
  // A named workspace that does not exist yet is created, like a named project.
  const missing=chosen!==undefined&&create&&!/^ws-/.test(String(chosen))&&!known.some(row=>row.name===String(chosen)||rowId(row)===String(chosen));
  const workspace=chosen===undefined?undefined:missing
    ?await session.call('/v1/workspaces','POST',{name:String(chosen)}).then(row=>({id:String(row.workspaceId??row.id),name:String(chosen)}))
    :select(known,chosen,'workspace');
  const projects=rowsOf((await session.call('/v1/projects'+(workspace?'?workspaceId='+rowId(workspace):''))).projects);
  const exists=selector===undefined||projects.some(row=>rowId(row)===String(selector)||row.name===String(selector));
  if(!exists&&create&&!/^prj-/.test(String(selector))) {
    const target=workspace??select((await session.call('/v1/workspaces')).workspaces,undefined,'workspace');
    const created=await session.call('/v1/projects','POST',{workspaceId:rowId(target),name:String(selector)});
    return {id:String(created.projectId??created.id),name:String(selector),workspaceId:rowId(target)};
  }
  const project=select(projects,selector,'project');
  return {id:rowId(project),name:clean(project.name),workspaceId:String(project.workspaceId??'')};
}
async function findTest(session:Session,settings:Row,projectId:string):Promise<{name:string; test?:Row}> {
  const direct=settings['test-id'];
  const value=direct??settings.test??'MiniPerf Cloud Test';
  if(typeof value==='string'&&/^https?:\/\//.test(value)) throw Error('A test link cannot be opened. Supply a MaxoPerf test ID or name.');
  if(/^tst-[a-f0-9]{10}$/.test(String(value))) {
    const test=await session.call('/v1/tests/'+value);
    return {name:clean(test.name),test:{...test,testId:String(value)}};
  }
  if(direct!==undefined||typeof value!=='string'||!value.trim()||/^\d+$/.test(value)) throw Error('Supply a MaxoPerf test ID (tst-…) or a test name. MaxoPerf has no numeric test IDs.');
  const matches=rowsOf((await session.call('/v1/tests?projectId='+projectId)).tests).filter(row=>row.name===value);
  if(matches.length>1) throw Error(`Ambiguous MaxoPerf test "${clean(value)}". Use test-id.`);
  return {name:value,...(matches[0]&&{test:matches[0]})};
}

async function locationCatalog(session:Session) {
  const data=await session.call('/v1/execution-locations');
  const catalog=new Map<string,Row>(), lines:string[]=[];
  for(const provider of rowsOf(mapping(data.managed,'managed').providers)) for(const region of rowsOf(provider.regions)) {
    const row={kind:'managed',cloudProvider:String(provider.id),region:String(region.id)};
    catalog.set(`${provider.id}:${region.id}`,row);
    if(!catalog.has(String(region.id))) catalog.set(String(region.id),row);
    lines.push(`${clean(provider.id)}:${clean(region.id)}\t${clean(region.label??region.name??region.id)}`);
  }
  for(const site of rowsOf(mapping(data.byoc,'byoc').privateDatacenters??[])) {
    const row={kind:'byoc',privateDatacenterId:String(site.id)};
    catalog.set(String(site.id),row);
    if(typeof site.name==='string'&&!catalog.has(site.name)) catalog.set(site.name,row);
    lines.push(`${clean(site.id)}\t${clean(site.name)}`);
  }
  return {catalog,lines};
}
/** Location weights split users; with locations-weighted: false the value is the engine count. */
async function locationPlan(session:Session,work:CloudWorkload,settings:Row) {
  const {catalog}=await locationCatalog(session);
  const declared=work.plan.executions.map(item=>item.settings.locations??work.config.locations);
  const distinct=new Set(declared.map(value=>JSON.stringify(value??null)));
  if(distinct.size>1) throw Error('MaxoPerf runs one location plan per test. Give every execution the same locations.');
  let wanted=declared[0];
  if(wanted===undefined||wanted===null) {
    const fallback=[settings['default-location'],'us-east-1',...catalog.keys()].find(key=>typeof key==='string'&&catalog.has(key));
    if(!fallback) throw Error('No MaxoPerf execution location is available');
    wanted={[fallback as string]:1};
  }
  if(!isObject(wanted)||!Object.keys(wanted).length) throw Error('locations must map a location to a positive number');
  const weighted=work.config['locations-weighted']!==false;
  return {rows:Object.entries(wanted).map(([key,value])=>{
    const row=catalog.get(key);
    if(!row) throw Error(`Unknown MaxoPerf location "${clean(key)}". Available: ${[...catalog.keys()].map(clean).join(', ')}. List them with -locations.`);
    if(typeof value!=='number'||!Number.isInteger(value)||value<1) throw Error('Location values must be positive whole numbers');
    return {...row,runnerCount:weighted?1:value,weight:value};
  })};
}
function cloudValue(value:unknown,source:string):unknown {
  return isObject(value)?value[source]??value.cloud??undefined:value;
}
/** One MaxoPerf test has one load profile; executions that disagree become members of a Vario test. */
const needsVario=(work:CloudWorkload)=>new Set(work.plan.executions.map(x=>JSON.stringify([x.settings['ramp-up']??null,x.settings['hold-for']??null,x.settings.iterations??null]))).size>1;
/** The most members a MaxoPerf Vario test takes. */
const varioMembers=20;
function loadProfile(work:CloudWorkload,source:string,agentCount:number) {
  const rows=work.plan.executions.map(item=>item.settings);
  const users=rows.reduce((sum,row)=>{
    const n=Number(cloudValue(row.concurrency,source)??1);
    if(!Number.isSafeInteger(n)||n<1) throw Error('concurrency must be a positive integer');
    return sum+n;
  },0);
  const first=rows[0]!,ramp=Math.ceil(durationMs(first['ramp-up'])/1000),hold=Math.ceil(durationMs(first['hold-for'])/1000);
  const iterations=first.iterations===undefined?undefined:Number(first.iterations);
  const counted=!hold&&(iterations!==undefined||!ramp);
  return {virtualUsers:users,agentCount,rampUpSeconds:ramp,
    ...(counted?{loadStopMode:'iterations',iterations:iterations??1}:{loadStopMode:'duration',durationSeconds:hold||1})};
}
function document(work:CloudWorkload,source:string,paths:Map<string,string>,discovered:Map<string,string[]>,token:string,output:Output) {
  const config=structuredClone(work.config),settings=mapping(config.settings,'settings');
  for(const key of ['artifacts-dir','aggregator','proxy','check-updates','plugins']) delete settings[key];
  const env=mapping(settings.env,'settings.env');
  delete env.MINIPERF_ARTIFACTS_DIR;
  const withheld=Object.keys(env).filter(key=>env[key]===token||isCredential(key));
  for(const key of withheld) delete env[key];
  if(withheld.length) output(`MaxoPerf: credential-like settings.env entries are not uploaded: ${withheld.map(clean).join(', ')}.`);
  if(!Object.keys(env).length) delete settings.env;
  // Result uploads stay local: the platform already records its own run.
  const sections=mapping(config.modules,'modules');
  const uploads=(name:string)=>name==='maxoperf'||isHostedSection(name,sections[name])||!builtinNames.has(name)&&!name.includes(':');
  const services=extractWorkspaceApm(named(config.services)).services,reporting=named(config.reporting).filter(x=>!uploads(String(x.module)));
  // Only modules this workload uses travel; merged client defaults and provider settings stay local.
  const used=new Set([...work.plan.executions.map(x=>x.executor),...[...services,...reporting].map(x=>String(x.module))]);
  const modules=Object.fromEntries(Object.entries(mapping(config.modules,'modules')).filter(([name])=>used.has(name)&&![source,'cloud','maxoperf','local'].includes(name)&&!isHostedSection(name,sections[name]))
    .map(([name,value])=>{const module={...mapping(value,'module')};for(const key of ['class','path','protocol-handlers','disable']) delete module[key];return [name,module] as const;})
    .filter(([,module])=>Object.keys(module).length));
  const execution=work.plan.executions.map(item=>{
    const out:Row={...item.settings,executor:item.executor};
    delete out.locations;
    for(const key of ['concurrency','throughput']) {
      const value=cloudValue(out[key],source);
      if(value===undefined||value===null) delete out[key];else out[key]=value;
    }
    const assets=item.executor==='jmeter'&&typeof item.scenario.script==='string'?discovered.get(item.scenario.script):undefined;
    if(assets?.length) out.files=[...new Set([...list(out.files),...assets])];
    return out;
  });
  const doc:Row={execution};
  if(config.scenarios!==undefined) doc.scenarios=config.scenarios;
  if(Object.keys(settings).length) doc.settings=settings;
  if(services.length) doc.services=services;
  if(reporting.length) doc.reporting=reporting;
  if(Object.keys(modules).length) doc.modules=modules;
  const yaml=stringify(replacePaths(doc,paths),{aliasDuplicateObjects:false});
  if(yaml.includes(token)) throw Error('The API key occurs in the workload configuration');
  return yaml;
}
/** MaxoPerf runners have no local plugin packages. Plugin IDs are always namespaced, so any
 * selected contribution fails here, before a test is written or a runner starts. */
export function assertNoPluginContributions({plan,config}:Pick<CloudWorkload,'plan'|'config'>) {
  const settings=mapping(config.settings,'settings'),modules=mapping(config.modules,'modules');
  const selected=(id:unknown)=>typeof id==='string'?mapping(modules[id],id).class??id:undefined;
  const used=[
    ...plan.executions.flatMap(x=>[x.executor,x.settings.reader,x.scenario.reader]),
    ...[...plan.services,...plan.reporting].flatMap(x=>x.module==='monitoring'?Object.keys(x):[x.module]),
    ...[settings.aggregator,...list(settings['sample-listeners'])].map(selected),
  ].filter((id):id is string=>typeof id==='string'&&id.includes(':'));
  if(used.length) throw Error(`Plugin contributions cannot run in MaxoPerf cloud: ${[...new Set(used)].map(clean).join(', ')}`);
}
const named=(v:unknown)=>list(v).map(x=>typeof x==='string'?{module:x}:mapping(x,'module'));
/**
 * Attach the referenced workspace connections and write their end-of-run criteria. Both calls replace
 * a whole list on the platform, so anything this upload would remove stops it instead of being dropped.
 */
/** The API returns a preset query with its expanded text, but accepts a preset or a text, never both. */
const queryInput=(query:Row)=>query.preset?Object.fromEntries(Object.entries(query).filter(([key])=>key!=='query'&&key!=='entitySelector')):query;
async function attachWorkspaceApm(session:Session,testId:string,apm:ReturnType<typeof extractWorkspaceApm>) {
  const owned=(row:Row)=>typeof row.message==='string'&&row.message.startsWith('miniperf:');
  const current=await session.call('/v1/tests/'+testId);
  const rows=rowsOf(current.failureCriteria??[]);
  if(!apm.criteria.length&&!rows.some(owned)) return;
  const previous=new Map(rows.filter(owned).map(row=>[String(row.message),row.id]));
  const keep=rows.filter(row=>!owned(row));
  const next=apm.criteria.map(row=>previous.has(String(row.message))?{...row,id:previous.get(String(row.message))}:row);
  // Attachments carry no tag of their own: a query is MiniPerf's when a MiniPerf-owned criterion points at it.
  const ownedQueries=new Set(rows.filter(row=>owned(row)&&!isSavedCriterion(String(row.message))).map(row=>row.apmIntegrationId+'/'+row.apmSignalId));
  const existing=apm.attachments.length||ownedQueries.size?rowsOf((await session.call('/v1/tests/'+testId+'/apm')).attachments??[]):[];
  const settingKeys=['sendMetrics','sendMarkers','tagRequests','traceSamplePercent'];
  const kept:Row[]=[];let dropped=false;
  const attachments=apm.attachments.map(a=>{
    const old=existing.find(item=>item.integrationId===a.integrationId);
    // The platform resets omitted settings to defaults, so carry over what the user set in the console.
    const queries=a.queries.map(query=>{
      if(!isSavedReference(query)) return query;
      const saved=rowsOf(old?.queries??[]).find(item=>item.key===query.key);
      if(!saved) throw Error('This test has no saved APM query '+clean(String(query.key))+' on connection '+clean(a.integrationId)+'. Save it in the console or give a preset or query.');
      return {...queryInput(saved),...query};
    });
    return old?{...Object.fromEntries(settingKeys.filter(k=>old[k]!==undefined).map(k=>[k,old[k]])),...a,queries}:{...a,queries};
  });
  for(const item of existing) {
    const mine=apm.attachments.find(a=>a.integrationId===item.integrationId);
    const all=rowsOf(item.queries??[]);
    const foreign=all.filter(q=>!ownedQueries.has(item.integrationId+'/'+q.key)&&!mine?.queries.some(n=>n.key===q.key));
    // A connection attached with no queries (console-only settings) is not ours either: a whole-list PUT would drop it.
    const bare=!all.length&&mine===undefined;
    if(all.length!==foreign.length||mine===undefined&&all.length) dropped=true;
    if((foreign.length||bare)&&apm.attachments.length) throw Error('The test already has MaxoPerf APM attachments that this upload would replace ('+clean(String(item.integrationId))+'). Detach them in the console or add them to the workload first.');
    if(!apm.attachments.length&&(foreign.length||bare)) kept.push(bare?item:{...item,queries:foreign.map(queryInput)});
  }
  if(apm.attachments.length) await session.call('/v1/tests/'+testId+'/apm','PUT',{attachments});
  else if(dropped) await session.call('/v1/tests/'+testId+'/apm','PUT',{attachments:kept});
  await session.call('/v1/tests/'+testId,'PATCH',{failureCriteria:[...keep,...next]});
}
type TestFiles=Map<string,{data:Buffer; role:string; type:string}>;
type Assets=Awaited<ReturnType<typeof collect>>;
/** The saved test body and files for the executions in `work`. Nothing is written here. */
async function prepareTest(session:Session,work:CloudWorkload,source:string,settings:Row,{parts,replacements,discovered}:Assets,output:Output) {
  const names=[...new Set(work.plan.executions.map(x=>x.executor))];
  const plan=await locationPlan(session,work,settings);
  const body={engineKind:names.length===1?names[0]:'miniperf',loadProfile:loadProfile(work,source,plan.rows.reduce((n,row)=>n+row.runnerCount,0)),locationPlan:plan};
  const files:TestFiles=new Map();
  files.set('miniperf-cloud.yml',{data:Buffer.from(document(work,source,replacements,discovered,session.token,output)),role:'entrypoint',type:'application/x-yaml'});
  for(const [name,blob] of parts) files.set(name,{data:Buffer.from(await blob.arrayBuffer()),role:'test_asset',type:blob.type});
  return {body,files};
}
/** Create or update one single test and make its files match. */
async function saveTest(session:Session,work:CloudWorkload,settings:Row,projectId:string,found:Awaited<ReturnType<typeof findTest>>,{body,files}:Awaited<ReturnType<typeof prepareTest>>) {
  let testId=found.test&&rowId(found.test);
  if(testId) await session.call('/v1/tests/'+testId,'PATCH',body);
  else testId=String((await session.call('/v1/tests','POST',{projectId,name:found.name,type:'single',authoringMode:'upload',...body})).testId);
  if(!/^tst-[a-f0-9]{10}$/.test(testId)) throw Error('MaxoPerf test identity unavailable; inspect the project before retrying');
  await attachWorkspaceApm(session,testId,extractWorkspaceApm(named(work.config.services)));
  const base=`/v1/tests/${testId}/files`;
  const remote=rowsOf((await session.call(base)).files);
  for(const file of remote) {
    const local=files.get(String(file.filename));
    if(local&&file.uploadState==='ready'&&file.fileRole===local.role&&file.sha256Hex===sha(local.data)) {files.delete(String(file.filename));continue;}
    if(local||settings['delete-test-files']!==false) await session.call(`${base}/${encodeURIComponent(String(file.fileId))}`,'DELETE');
  }
  for(const [filename,file] of files) {
    const init=await session.call(base+'/initiate-upload','POST',{filename,contentType:file.type,expectedSizeBytes:file.data.length,fileRole:file.role});
    await session.client.putPresigned(String(init.uploadUrl),file.data,file.type);
    await session.call(`${base}/${encodeURIComponent(String(init.fileId))}/complete-upload`,'POST',{sha256Hex:sha(file.data)});
  }
  return testId;
}
/** Create or update the saved test (or the Vario test and its members) from the local workload. */
async function upload(session:Session,work:CloudWorkload,source:string,settings:Row,projectId:string,output:Output) {
  const unsupported=[...new Set(work.plan.executions.map(x=>x.executor))].filter(name=>!engines.includes(name));
  if(unsupported.length) throw Error(`MaxoPerf cloud does not run these executors: ${unsupported.join(', ')}`);
  const vario=needsVario(work);
  if(vario) {
    if(work.plan.executions.length>varioMembers) throw Error(`A MaxoPerf Vario test takes at most ${varioMembers} executions with different load profiles`);
    const apm=extractWorkspaceApm(named(work.config.services));
    if(apm.attachments.length||apm.criteria.length) throw Error('Workspace APM references are not supported for executions with different load profiles. Give every execution the same ramp-up, hold-for and iterations, or remove the references.');
  }
  const assets=await collect(work,true);
  const found=await findTest(session,settings,projectId);
  if(found.test&&(found.test.type==='vario')!==vario) throw Error(vario
    ?`MaxoPerf test "${clean(found.name)}" is a single test, but these executions have different load profiles and need a Vario test. Choose another name with the test setting.`
    :`MaxoPerf test "${clean(found.name)}" is a Vario test, but these executions share one load profile. Choose another name with the test setting.`);
  if(!vario) return saveTest(session,work,settings,projectId,found,await prepareTest(session,work,source,settings,assets,output));
  // Every member is checked and built before the first write.
  const members=[];
  for(const [index,item] of work.plan.executions.entries()) {
    const part={...work,plan:{...work.plan,executions:[item]}};
    const name=`${found.name} [execution ${index+1}]`;
    const existing=await findTest(session,{test:name},projectId);
    if(existing.test?.type==='vario') throw Error(`MaxoPerf test "${clean(name)}" is a Vario test and cannot be a member`);
    const label=typeof item.settings.scenario==='string'?item.settings.scenario:item.executor;
    members.push({part,existing,label:clean(label).slice(0,200),prepared:await prepareTest(session,part,source,settings,assets,output)});
  }
  output(`MaxoPerf: executions have different load profiles, so they run as members of the Vario test "${clean(found.name)}". Failure criteria are evaluated in each member.`);
  const rows=[];
  for(const [index,member] of members.entries())
    rows.push({sourceTestId:await saveTest(session,member.part,settings,projectId,member.existing,member.prepared),label:member.label,position:index+1});
  let testId=found.test&&rowId(found.test);
  if(testId) await session.call('/v1/tests/'+testId,'PATCH',{vario:{members:rows}});
  else testId=String((await session.call('/v1/tests','POST',{projectId,name:found.name,type:'vario',varioIntent:'generic',members:rows})).testId);
  if(!/^tst-[a-f0-9]{10}$/.test(testId)) throw Error('MaxoPerf test identity unavailable; inspect the project before retrying');
  return testId;
}

/** Complete read-only commands before local services, plugins or reporters start. */
export async function cloudPreflight(config:Row,requireLocations:boolean,output:Output,signal?:AbortSignal):Promise<boolean> {
  const name=typeof config.provisioning==='string'?config.provisioning:'local';
  const modules=isObject(config.modules)?config.modules:{};
  const provider=modules[name];
  const kind=isObject(provider)&&typeof provider.class==='string'?builtinClass(provider.class):name;
  if(kind!=='cloud'&&!requireLocations) return false;
  const reporting=list(config.reporting).map(item=>String(isObject(item)?item.module:item));
  const settings=hostedSettings(modules,[...reporting.filter(x=>!builtinNames.has(x)&&!x.includes(':')),name]);
  for(const field of ['dump-locations','prepare-only']) if(settings[field]!==undefined&&typeof settings[field]!=='boolean') throw Error(`modules.cloud.${field} must be a boolean`);
  if(requireLocations&&(kind!=='cloud'||settings['dump-locations']!==true)) throw Error('-locations requires read-only cloud location discovery');
  if(settings['dump-locations']!==true&&settings['prepare-only']!==true) return false;
  await maxoperfPreflight(settings,output,signal);
  return true;
}
/** `-locations` and `prepare-only`: reads only. */
export async function maxoperfPreflight(settings:Row,output:Output,signal?:AbortSignal) {
  settings=cloudOptions(settings);
  validate(settings,output);
  const session=await connect(settings,output,signal);
  if(settings['dump-locations']===true) {
    output(['Available cloud locations','ID\tName',...(await locationCatalog(session)).lines].join('\n'));
    return;
  }
  const project=await resolveProject(session,settings,false);
  const found=await findTest(session,settings,project.id);
  output(`Cloud preflight: workspace ${project.workspaceId}, project ${project.id}, test ${found.test?rowId(found.test):'not created yet'} (${clean(found.name)})`);
}

export interface MaxoPerfCloudOptions {
  workload:CloudWorkload; source:string; hasLocalExecutions:boolean; output?:Output;
  onRemoteResults?:(result:{aggregate:unknown;errors:unknown},report:CloudFinalReport)=>void|Promise<void>;
}
/** The platform answered and refused the request, so nothing was created. Aborts, timeouts, 5xx and network errors stay ambiguous. */
const refused=(error:unknown)=>error instanceof HostedError&&error.status<500&&error.status!==408;
export function createMaxoPerfCloudProvisioner(input:Row,options:MaxoPerfCloudOptions):LifecycleInstance {
  const settings=cloudOptions(input),output=options.output??(()=>{});
  validate(settings,output);
  requiredKey(settings,()=>{});
  // A location listing or preflight is complete once it has been printed.
  if(settings['dump-locations']===true||settings['prepare-only']===true) return {
    async prepare(context) {await maxoperfPreflight(settings,output,context?.signal);},
    check(){return true;}
  };
  if(!options.onRemoteResults&&settings.detach!==true) throw Error('Remote result consumer is required');
  const interval=durationMs(settings['check-interval']??5);
  let session:Session,testId:string,runId:string|undefined,ended=false,next=0,misses=0,reportMisses=0;
  // One key per launch: replaying it after a lost reply returns the run that was already created.
  const launchKey=randomUUID();let posted=false;
  return {
    async prepare(context) {
      const uploads=options.hasLocalExecutions&&settings['launch-existing-test']!==true;
      if(uploads) assertNoPluginContributions(options.workload);
      session=await connect(settings,output,context?.signal);
      const project=await resolveProject(session,settings,options.hasLocalExecutions);
      if(uploads) {
        testId=await upload(session,options.workload,options.source,settings,project.id,output);
        link(`MaxoPerf test ${testId}: ${session.console}/tests/${testId}`);
      } else {
        // Nothing is uploaded, so a workspace reference would never attach or write its end-of-run criteria.
        if(extractWorkspaceApm(named(options.workload.config.services)).attachments.length)
          throw Error('launch-existing-test cannot apply workspace APM references: remove them or let the upload write them.');
        if(options.hasLocalExecutions) output('launch-existing-test: the saved MaxoPerf test runs; the local workload is not uploaded.');
        const found=await findTest(session,settings,project.id);
        if(!found.test) throw Error(`No saved MaxoPerf test "${clean(found.name)}"`);
        testId=rowId(found.test);
      }
    },
    async startup() {
      posted=true;
      let run:Row;
      try {run=await session.call('/v1/runs','POST',{testId},{'Idempotency-Key':launchKey});}
      catch(error) {if(refused(error)) posted=false;throw error;}
      if(!/^run-[a-f0-9]{10}$/.test(String(run.runId))) throw Error('MaxoPerf run identity unavailable; check the console before retrying');
      runId=String(run.runId);
      link(`Remote run started: ${runId}\n${session.console}/runs/${runId}`);
      if(settings['public-report']===true) {
        const share=await session.call(`/v1/runs/${runId}/share`,'POST',{expiry:'1month'});
        link(`Public report (1 month): ${clean(share.url)}`);
      }
    },
    async check() {
      if(settings.detach===true) return true;
      if(Date.now()<next) return false;
      next=Date.now()+interval;
      let status:unknown;
      // A rejected request fails at once; a passing fault is read again at the next interval.
      const transient=(error:unknown)=>!session.signal?.aborted&&!(error instanceof HostedError&&error.status<500&&error.status!==429&&error.status!==408);
      try {status=(await session.call('/v1/runs/'+runId)).status;misses=0;}
      catch(error) {
        if(!transient(error)||++misses>=5) throw error;
        return false;
      }
      if(typeof status!=='string'||!status) throw Error('MaxoPerf run status is unavailable');
      if(!['passed','failed','cancelled'].includes(status)) return false;
      ended=true;
      const base='/v1/runs/'+runId;
      let summary:Row,overview:Row,errors:Row;
      try {
        summary=await session.call(base+'/executive-summary?includeShareLink=false');
        overview=await session.call(base+'/dashboard/overview');errors=await session.call(base+'/dashboard/errors');
      } catch(error) {
        if(!transient(error)||++reportMisses>=5) throw error;
        return false;
      }
      const verdict=isObject(summary.criteria)?summary.criteria.verdict:undefined;
      const aggregate={requestStats:summary.requestStats,latencyBars:overview.latencyBars,
        durationMs:isObject(summary.run)?summary.run.durationMs:undefined};
      await options.onRemoteResults!({aggregate,errors},{aggregate,errors,reportUrl:session.console+'/runs/'+runId});
      if(verdict==='failed') throw new CriteriaExit(3,'Remote run failed its failure criteria',{rule:0});
      if(status!=='passed') throw Error('Remote run '+status);
      return true;
    },
    async shutdown() {
      // The session signal is already aborted on interrupt; the stop request needs its own.
      if(!runId&&posted&&settings.detach!==true) {
        // The launch was interrupted before its reply. The server may still have created a billable run.
        try {
          const run=await session.call('/v1/runs','POST',{testId},{'Idempotency-Key':launchKey},AbortSignal.timeout(30000));
          if(/^run-[a-f0-9]{10}$/.test(String(run.runId))) runId=String(run.runId);
        } catch(error) {
          // A definitive rejection means no run exists; the startup error already says why. A refused
          // key or a rate limit on the replay says nothing about the request whose reply was lost.
          if(refused(error)&&![401,403,429].includes((error as HostedError).status)) return;
          const unresolved='The interrupted launch could not be resolved; check the MaxoPerf console for a run of test '+testId+' and cancel it';
          link(unresolved);throw Error(unresolved,{cause:error});}
      }
      // Printed here because only the first error of a failed run is reported.
      if(runId&&!ended&&settings.detach!==true) try {await session.call(`/v1/runs/${runId}/cancel`,'POST',{},undefined,AbortSignal.timeout(30000));}
      catch(error) {link(`MaxoPerf: run ${runId} was not cancelled and may still be running; cancel it at ${session.console}/runs/${runId}`);throw error;}
    },
  };
}

const slug=(value:string)=>value.toLowerCase().replace(/[^a-z0-9_-]+/g,'-').replace(/^[-_]+|-+$/g,'').slice(0,80)||'results';
export interface MaxoPerfReporterOptions {
  entrypoint?:string; artifactsDir:string; output?:Output; warning?:Output;
  /** The KPI file the run is writing; without it results are only uploaded at the end. */
  kpiPath?:string; failed?:()=>boolean; liveIntervalMs?:number;
  /** Needed for generate-failed-transactions. */
  results?:ResultAggregator; functionalMode?:boolean;
}
export function createMaxoPerfReporter(spec:Row,moduleSettings:Row,options:MaxoPerfReporterOptions):Reporter {
  const settings={...cloudOptions(moduleSettings),...cloudOptions(spec)},output=options.output??(()=>{});
  validate(settings,output);
  if(settings['upload-artifacts']===true) output('MaxoPerf: upload-artifacts is not supported; only results are uploaded, not local artifacts.');
  for(const [key,why] of [['detach','it applies to cloud runs'],['prepare-only','it applies to cloud runs']] as const)
    if(settings[key]===true) throw Error(`Setting ${key} is not supported for local result upload: ${why}.`);
  const wanted=settings['generate-failed-transactions'];
  if(wanted!==undefined&&typeof wanted!=='boolean') throw Error('generate-failed-transactions requires a boolean');
  const failures=wanted&&options.results
    ?failedTransactions({...options,results:options.results},[settings.token,process.env.MAXOPERF_API_KEY]):undefined;
  if(settings['send-data']===false) {
    output('MaxoPerf: send-data is false; no results are uploaded.');
    return failures?{onSample:failures.onSample,flush:()=>failures.write(null,null)}:{};
  }
  const anonymous=!apiKey(settings,()=>{});
  if(anonymous&&foreignAddress(settings)) throw Error('Setting address points to another service. Remove it, or set MAXOPERF_API_KEY.');
  if(anonymous&&settings['upload-evidence']===true) throw Error('Setting upload-evidence needs an API key. Set MAXOPERF_API_KEY.');
  const fallback=options.entrypoint?basename(options.entrypoint,extname(options.entrypoint)):'miniperf';
  const name=slug(String(settings['report-name']??settings.test??fallback)).slice(0,72)+'-results';
  let session:Session,project:{id:string},live:ReturnType<typeof liveResults>|undefined,done:Promise<void>|undefined;
  const source=async()=>(await localReportSource(await realpath(options.artifactsDir),anonymous?anonymousLimits:receiverLimits).catch(error=>{
    throw Error('MaxoPerf results were not uploaded: '+(error as Error).message);
  })).report;
  return {
    ...(failures&&{onSample:failures.onSample}),
    async prepare(context) {
      if(anonymous) {
        output('MaxoPerf: no API key; results upload anonymously after the run and expire after 24 hours.');
        return;
      }
      session=await connect(settings,output,context?.signal);
      project=await resolveProject(session,settings,true);
      const streaming=settings.live!==false&&options.kpiPath!==undefined;
      output(`MaxoPerf: results upload after the run to project ${project.id} as "${name}"${streaming?', with live results during the run':''}.`);
      if(streaming) {
        const {timeoutMs}=endpoints(settings);
        live=liveResults({projectId:project.id,name,kpiPath:options.kpiPath!,timeoutMs:Math.min(timeoutMs,10000),console:session.console,link,
          warn:options.warning??output,intervalMs:options.liveIntervalMs,
          call:(path,method,body)=>session.call(path,method,body,undefined,AbortSignal.timeout(Math.min(timeoutMs,10000)))});
      }
    },
    flush() {return done??=(async()=>{
      // An interrupted run still publishes what it measured.
      await live?.finish(options.failed?.()??false);
      // Written first, so a failed upload cannot lose it.
      await failures?.write(null,null);
      const report=await source();
      if(anonymous) {
        const {api,timeoutMs}=endpoints(settings);
        const stored=await uploadAnonymous(api,report,timeoutMs,output);
        link(`MaxoPerf results (anyone with the link can read them until ${stored.expiresAt}): ${stored.url}`);
        link(`Keep them with an account: ${miniperf} cloud claim ${stored.digest} --apply (claim token saved in ${stored.file})`);
        return;
      }
      const call=(path:string,method?:string,body?:unknown)=>session.call(path,method,body,undefined,AbortSignal.timeout(60000));
      const root=`/v1/projects/${project.id}/miniperf/${name}`;
      const receipt=await call(root+'/reports','PUT',{payload:report});
      link(`MaxoPerf results stored: ${webUrl(receipt.consoleUrl)??`${session.api}${root}/reports/${report.contentSha256}?revision=${noSourceRevision}`}`);
      link(`Report digest: ${report.contentSha256} (name ${name}, project ${project.id}, account ${session.client.accountId})`);
      const at=`${root}/reports/${report.contentSha256}`,query='?revision='+noSourceRevision;
      if(settings['upload-evidence']===true) {
        const entries=await collectEvidence(await realpath(options.artifactsDir),report);
        await call(at+'/evidence'+query,'PUT',{entries});
        output(`MaxoPerf: attached ${entries.length} redacted evidence samples.`);
      }
      if(settings['public-report']===true) {
        const share=await call(at+'/share'+query,'POST',{expiry:'1month'});
        link(`Public report (1 month): ${clean(share.url)}`);
      }
    })();},
  };
}
