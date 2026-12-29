import {fetch} from '../fetch.js';
import {parseStrictJson} from './strict-json.js';
import {parseArgs} from '../cli-options.js';
import {readFileSync} from 'node:fs';
import {setTimeout as delay} from 'node:timers/promises';
import {parse as parseYaml} from 'yaml';
import {z} from 'zod';
import {checked,journeyBundle,restoreJourney} from './exchange.js';
import {type externalReport,localReportSource} from './local-report.js';
import {reportActions,reportOperation,type ReportAction} from '../services/maxoperf-reports.js';

const help=`miniperf cloud run FILE [--region REGION] [--workers N] [--seconds N] [--name NAME]
  Run a journey file on MaxoPerf: one review, one question, then upload, register and start.
  Without a terminal it prints the command that starts exactly the reviewed run.
  [--origin URL] [--account ID] [--project ID] [--token-env VARIABLE] [--json]
  [--public-env FILE] [--secret-refs FILE] [--tunnel-refs FILE]
  [--base new|SHA256 --key REQUEST_ID --apply --confirm SHA256 --authorize-load]
  Environment: MAXOPERF_API_KEY, MAXOPERF_ACCOUNT_ID, MAXOPERF_PROJECT_ID, MAXOPERF_API_URL, MAXOPERF_REGION.

miniperf cloud sources --origin URL --account ID --project ID --token-env VARIABLE [--json]
  List up to 1000 uploads and restores, newest first. Only revision metadata is returned.
miniperf cloud push [project.yaml] [--apply --revision SHA256 --base new|PREVIOUS_SHA256 [--base-sequence N]]
miniperf cloud pull [--at REVISION] [--apply --revision SHA256 --output NEW_DIRECTORY]
miniperf cloud diff [project.yaml] [--at REVISION]
miniperf cloud sync [project.yaml] [--direction push|pull] [same options as push or pull]
miniperf cloud upload-results RESULTS_DIRECTORY [--at REVISION] [--apply --revision PROJECT_SHA256 --digest REPORT_SHA256]

miniperf cloud share DIGEST [--expiry 1day|2weeks|1month|1year] [--at REVISION] [--apply]
  Create a public link to a stored report. Anyone with the link can read it. Replaces the previous link.
miniperf cloud unshare DIGEST [--at REVISION] [--apply]
miniperf cloud claim DIGEST|LINK [--apply]
  Move an anonymous upload into --project under --name. DIGEST uses the claim token saved on this machine.
miniperf cloud evidence RESULTS_DIRECTORY [--at REVISION] [--apply --digest REPORT_SHA256]
  Attach up to 200 redacted failure samples, including response snippets, to an uploaded report.
  --at is only needed for reports stored against a pushed project revision.

miniperf cloud compile --revision SHA256 --test ID --output NEW_NAME --max-calls N --key REQUEST_ID [--apply --authorize-generation]
miniperf cloud compile-status --revision SHA256 --test ID --output NEW_NAME --max-calls N --key ORIGINAL_REQUEST_ID
  Preview offline. Applying can send instructions to AI and saves a separate project without starting a test.
  Use 0 to 100 compiler calls. Check an uncertain result with compile-status and the same inputs.

miniperf cloud register --revision SHA256 (--region REGION --workers N | --regions JSON|@FILE) --seconds N --key REQUEST_ID --output REVIEW.json [--apply]
  --regions accepts ordered AWS groups for load plans only, e.g.
    '[{"region":"us-east-1","count":2,"weight":2},{"region":"eu-west-1","count":1,"weight":1}]'
  Use --regions @regions.json for the same array in a regular UTF-8 file (up to 64 KiB, no symlinks).
  [--public-env FILE]  JSON map of nonsecret values, visible in plaintext in the cloud and review
  [--secret-refs FILE]  JSON map of names to MaxoPerf secret IDs only, unavailable with runtime AI
  [--tunnel-refs FILE]  JSON map of aliases to {id, origin} for HTTPS tunnels
  [--resource-sha256 HEX]  Pin a resource with --tunnel-refs and --workers 1, without runtime AI or --secret-refs
  [--runtime-origin ORIGIN ... --runtime-mode act|assert|decide ... --max-decisions N --share-evidence]
miniperf cloud review --test ID [--output NEW_REVIEW.json --apply]
  Read the current registered test. Applying saves a new local review file without starting load.
miniperf cloud run REVIEW.json --key REQUEST_ID [--apply --confirm SHA256 --authorize-load]

miniperf cloud status REVIEW.json --key ORIGINAL_LAUNCH_KEY
miniperf cloud cancel REVIEW.json --key ORIGINAL_LAUNCH_KEY [--mode graceful|kill] [--apply --confirm SHA256]

Required for all commands except sources, run FILE, status and cancel
  --origin URL --account ID --project ID --name NAME --token-env VARIABLE
status and cancel read account, project and name from the saved review. Origin and token come from
the options or MAXOPERF_API_URL and MAXOPERF_API_KEY, never from the file.

Journeys can combine public values, tunnels and runtime AI in one review.
For decide, review decisionGrant, controls and syncStartRequired before authorizing a launch.
Approve each AI origin explicitly with --runtime-origin. Tunnel bindings grant no AI permissions.
Load scripts cannot use public values, secret references, tunnel references or runtime AI.
Preview first, review the destination and file list, then repeat with --apply.
Use --json for automation. Only cloud run with explicit approval starts billable load.`;

const str={type:'string'} as const, flag={type:'boolean'} as const;
function parse(args:string[]) {
  try {
    const parsed=parseArgs({args,tokens:true,allowPositionals:true,options:{
      'public-env':str,'secret-refs':str,'tunnel-refs':str,'resource-sha256':str,'runtime-origin':{...str,multiple:true},'runtime-mode':{...str,multiple:true},'max-decisions':str,'share-evidence':flag,
      test:str,'max-calls':str,'authorize-generation':flag,
      mode:str,workers:str,seconds:str,key:str,region:str,regions:str,confirm:str,'authorize-load':flag,
      at:str,expiry:str,origin:str,account:str,project:str,name:str,'token-env':str,revision:str,digest:str,
      base:str,'base-sequence':str,direction:str,output:{...str,short:'o'},apply:flag,json:flag,help:{...flag,short:'h'}
    }});
    const names=parsed.tokens.filter(t=>t.kind==='option').map(t=>t.name).filter(name=>name!=='runtime-origin'&&name!=='runtime-mode');
    if(new Set(names).size!==names.length) throw Error();
    return parsed;
  } catch {throw Error('Unknown, duplicate or incomplete option.\n'+help);}
}
type Options=ReturnType<typeof parse>['values'];
const sha=z.string().regex(/^[a-f0-9]{64}$/);
const receipt=z.object({revision:sha,digest:sha,sequence:z.int().positive(),
  consoleUrl:z.string().max(2048).regex(/^https?:\/\/[^\s\x00-\x1f\x7f-\x9f]+$/).optional()});
const envelope=z.object({revision:sha,digest:sha.optional(),sequence:z.int().positive().optional(),payload:z.object({revision:sha}).passthrough()});
class CloudError extends Error {}

export type CloudScope=Required<Pick<Options,'origin'|'account'|'project'|'name'|'token-env'>>;
type Submission='tests'|'runs'|'receipts'|'compilations'|'compilation-receipts';

export function cloudProjectDestination(v:Partial<CloudScope>) {
  const {account,project,origin}=v;
  const id=/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/;
  if(!account||!project||!id.test(account)||!id.test(project))
    throw Error('Supply --account and --project using valid identifiers.');
  const url=origin && URL.canParse(origin)?new URL(origin):undefined;
  const loopback=url&&(['localhost','[::1]'].includes(url.hostname)||/^127\.\d+\.\d+\.\d+$/.test(url.hostname));
  if(!origin||!url||!/^https?:\/\/[^/\\?#@\s]+\/?$/i.test(origin)||
      (url.protocol!=='https:'&&!loopback))
    throw Error('Provide --origin as an HTTPS origin or a loopback HTTP origin without credentials or paths.');
  const variable=v['token-env'];
  if(!variable||!/^[a-zA-Z_]\w*$/.test(variable)) throw Error('Supply --token-env with a valid environment variable name.');
  return {origin:url.origin,account,project};
}

export function cloudDestination(v:Partial<CloudScope>) {
  const {name}=v;
  if(!name||!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(name))
    throw Error('Supply --name using a valid identifier.');
  return {...cloudProjectDestination(v),name};
}

type ProjectScope=Omit<CloudScope,'name'>;
export function readSourceRevisions(scope:ProjectScope,signal?:AbortSignal) {
  return projectRequest(scope,cloudProjectDestination(scope),signal)();
}

function projectRequest(v:Partial<CloudScope> & {at?:string},destination:ReturnType<typeof cloudProjectDestination> & {name?:string},signal?:AbortSignal) {
  const {origin,project}=destination;
  const history=destination.name===undefined;
  const token=process.env[v['token-env']!]?.trim();
  if(!token||!/^[\x21-\x7e]+$/.test(token)) throw Error('Set the bearer token in the environment variable named by --token-env.');
  const root=origin+'/v1/projects/'+project+'/miniperf/';
  const endpoint=root+(destination.name??'sources/revisions');
  return async function request(body?:unknown,resource?:'reports'|{testId:string},post?:{action:Submission;key:string}|{action:'cancel';runId:string}) {
    const write=body!==undefined;
    const review=typeof resource==='object';
    const max=write||review?65536:history?512*1024:24*1024*1024;
    const compilation=post?.action==='compilations'||post?.action==='compilation-receipts';
    const timeout=compilation?175000:post?90000:30000;
    try {
      const target=post?.action==='cancel'?destination.origin+'/v1/runs/'+post.runId+'/cancel':
        post?.action==='runs'?destination.origin+'/v1/runs':
        post?root+post.action:
        review?root+'tests/'+resource.testId+'/review':
        endpoint+(resource==='reports'?'/reports':!history&&!write&&v.at?'?revision='+v.at:'');
      const send=()=>fetch(target,{
        method:post?'POST':write?'PUT':'GET',redirect:'error',signal:AbortSignal.any([AbortSignal.timeout(timeout),...(signal?[signal]:[])]),
        headers:{Authorization:'Bearer '+token,'X-Account-Id':destination.account,Accept:'application/json',
          ...(post&&'key' in post?{'Idempotency-Key':post.key}:{}),
          ...(write?{'Content-Type':'application/json'}:{})},
        body:write?JSON.stringify(body):undefined
      });
      let response=await send();
      // The service checks one project at a time and answers 503 while it is busy. The key makes a repeated registration the same one.
      for(const wait of post?.action==='tests'?[3000,7000,15000]:[]){
        if(response.status!==503)break;
        await response.body?.cancel().catch(()=>{});
        await delay(wait,undefined,{signal});
        response=await send();
      }
      if(!response.ok) {
        const service=write&&response.status<500?await serviceMessage(response,token):undefined;
        await response.body?.cancel().catch(()=>{});
        try {
        if(post?.action==='cancel')throw new CloudError('Cancellation returned HTTP '+response.status+'. Check cloud status before retrying.');
        if(!write&&!history&&!review&&response.status===404) return null;
        if(review&&response.status===409)throw new CloudError('Review conflict. Verify the current test registration and destination.');
        if(compilation&&response.status===409)throw new CloudError('Compilation conflict. Check the original key, source revision and output name with cloud compile-status.');
        if(compilation&&response.status>=500)throw Error();
        if(post?.action==='receipts'&&response.status===409)throw new CloudError('Receipt conflict. Use the original launch key and unchanged review.');
        if(post?.action==='runs'&&response.status>=500)throw new CloudError('Launch unconfirmed (HTTP '+response.status+'). Check cloud status with the same review and key before retrying.');
        if(post&&response.status===409) throw new CloudError('Launch or registration conflict. Check the original request key and review the selected revision.');
        if(response.status===409) throw new CloudError('Revision conflict. Run cloud diff, reconcile both copies and preview again.');
        if([401,403].includes(response.status)) throw new CloudError('Access denied. Check the token, account and project permissions.');
        throw new CloudError('Cloud API returned HTTP '+response.status+'. Verify remote state before retrying.');
        } catch(error) {throw Object.assign(error as Error,{status:response.status,service});}
      }
      if(!response.body||Number(response.headers.get('content-length'))>max||
          !/^application\/json\b/i.test(response.headers.get('content-type')??'')) {
        await response.body?.cancel();
        throw Error();
      }
      const chunks:Buffer[]=[];
      let bytes=0;
      for await(const chunk of response.body) {
        bytes+=chunk.byteLength;
        if(bytes>max) throw Error();
        chunks.push(Buffer.from(chunk));
      }
      const raw=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks));
      const result:unknown=review||post?.action==='tests'?parseStrictJson(raw):JSON.parse(raw);
      if(!result || typeof result!=='object') throw Error();
      if((compilation||history||review)&&response.status!==200)throw Error();
      if(post?.action==='cancel'&&response.status!==202)throw Error();
      if(post?.action==='receipts'){
        if(response.status!==200)throw Error();
        return {receipt:result,capture:response.headers.get('X-MiniPerf-Capture-Status')};
      }
      if(post?.action==='runs'){
        const replayed=response.headers.get('idempotent-replayed')==='true';
        if(response.status!==(replayed?200:201)||Array.isArray(result))throw Error();
        return {...result,replayed};
      }
      return result;
    } catch (error) {
      // Neither transport nor parser diagnostics may include remote bodies or credentials.
      if(error instanceof CloudError) throw error;
      if(compilation) throw new CloudError('Compilation unconfirmed. Check cloud compile-status with the same destination, inputs and key before retrying.');
      if(post?.action==='cancel')throw new CloudError('Cancellation unconfirmed. Check cloud status before retrying.');
      if(post?.action==='runs')throw new CloudError('Launch unconfirmed. Check cloud status with the same review and key before retrying.');
      if(post?.action==='receipts')throw new CloudError('Receipt lookup failed. Check the destination and retry cloud status with the same review and key.');
      if(post) throw new CloudError('Cloud operation unconfirmed. Retry only with the same destination, body and request key.');
      throw new CloudError(write?'Cloud write unconfirmed. Verify the destination before retrying.':
        'Could not read the cloud response. Check the origin and server. Redirects are disabled.');
    }
  };
}

/** The reason a refused write gives. Bounded, printable and without the token. */
async function serviceMessage(response:Response,token:string){
  if(!response.body||!/^application\/json\b/i.test(response.headers.get('content-type')??''))return;
  try {
    const chunks:Uint8Array[]=[];
    let bytes=0;
    for await(const chunk of response.body){chunks.push(chunk);if((bytes+=chunk.byteLength)>4096)return;}
    const body=JSON.parse(Buffer.concat(chunks).toString()) as {message?:unknown;error?:{message?:unknown}};
    const text=[body.message??body.error?.message].flat().filter(part=>typeof part==='string').join(', ');
    return text.replaceAll(token,'[redacted]').replace(/[\x00-\x1f\x7f-\x9f]+/g,' ').slice(0,300)||undefined;
  } catch {return;}
}

export function cloudTarget(v:Partial<CloudScope> & {at?:string},signal?:AbortSignal) {
  if(v.at!==undefined&&!sha.safeParse(v.at).success) throw Error('Invalid selected revision.');
  const destination=cloudDestination(v);
  const request=projectRequest(v,destination,signal);
  async function read() {
    const result=await request();
    if(result===null){
      if(v.at) throw Error('Selected cloud revision not found. Check the revision and destination.');
      return null;
    }
    const parsed=envelope.safeParse(result);
    if(!parsed.success) throw Error('Invalid cloud project response.');
    const {revision,...payload}=parsed.data.payload;
    const bundle=checked(payload);
    if(v.at!==undefined&&revision!==v.at||revision!==parsed.data.revision||revision!==bundle.summary.revision||
        parsed.data.digest!==undefined&&revision!==parsed.data.digest) throw Error('Cloud project revision mismatch.');
    return {...bundle,sequence:parsed.data.sequence};
  }
  async function write(body:unknown,revision:string,digest:string,report=false) {
    const result=receipt.safeParse(await request(body,report?'reports':undefined));
    if(!result.success||result.data.revision!==revision||result.data.digest!==digest)
      throw Error('Cloud receipt mismatch. Verify the destination before retrying.');
    return result.data;
  }
  function push(local:Bundle,base:string,baseSequence?:number) {
    const {revision}=local.summary;
    return write({base:base==='new'?null:base,...(baseSequence?{baseSequence}:{}),payload:{...local.payload,revision}},revision,revision);
  }
  function upload(report:Awaited<ReturnType<typeof externalReport>>,revision:string) {
    return write({revision,payload:report},revision,report.contentSha256,true);
  }
  const submit=(action:Submission,key:string,body:unknown)=>request(body,undefined,{action,key});
  const cancelRun=(runId:string,mode:'graceful'|'kill')=>{
    if(!/^run-[a-f0-9]{10}$/.test(runId))throw Error('Invalid run ID.');
    return request({mode},undefined,{action:'cancel',runId});
  };
  function readReview(testId:string){
    if(typeof testId!=='string'||!/^tst-[a-f0-9]{10}$/.test(testId))throw Error('Supply --test with a valid test ID.');
    return request(undefined,{testId});
  }
  return {destination,read,push,upload,submit,cancelRun,readReview};
}

type Bundle=ReturnType<typeof checked>;
export function changes(previous:Bundle|null,next:Bundle) {
  const before=new Map(previous?.summary.assets.map(a=>[a.path,a.sha256]));
  const after=new Map(next.summary.assets.map(a=>[a.path,a.sha256]));
  return {
    added:[...after.keys()].filter(k=>!before.has(k)),
    changed:[...after.keys()].filter(k=>before.has(k)&&before.get(k)!==after.get(k)),
    removed:[...before.keys()].filter(k=>!after.has(k))
  };
}

export function manifest(bundle:Bundle) {
  const {bindings}=bundle.summary;
  const missing=(keys:string[])=>keys.filter(key=>!Object.hasOwn(process.env,key));
  const localReferences=Object.entries(bundle.payload.files).filter(([,data])=>
    /\b(?:localhost|127\.0\.0\.1)\b|\[::1\]|\b(?:cdp|wsEndpoint|executablePath|tunnel)\s*:|\$\{tunnel\./i.test(Buffer.from(data,'base64').toString())
  ).map(([name])=>name);
  return {...bundle.summary,missingLocalBindings:{secret:missing(bindings.secret),env:missing(bindings.env)},localReferences};
}

export function bindingLines({bindings,missingLocalBindings}:ReturnType<typeof manifest>) {
  return (['env','secret'] as const).flatMap(key=>[
    ...(bindings[key].length?['Rebind '+key+' by name · '+bindings[key].join(', ')]:[]),
    ...(missingLocalBindings[key].length?['Missing locally · '+missingLocalBindings[key].join(', ')]:[])
  ]);
}

/** A saved review is known by its content, whatever its name is. */
function isJourney(path:string){
  const yaml=/\.ya?ml$/i.test(path);
  try{
    const content=parseYaml(readFileSync(path,'utf8'),{logLevel:'error'}) as Record<string,unknown>;
    if(content.schemaVersion!==undefined&&content.destination!==undefined)return false;
    return yaml||'execution' in content||'scenarios' in content;
  }catch{return yaml;}
}

export async function cloudCommand(args:string[]):Promise<number> {
  const {positionals:[action,path,...extra],values:v}=parse(args);
  if(!action||v.help){console.log(help);return 0;}
  if((reportActions as readonly string[]).includes(action)){
    const allowed=['origin','account','project','name','token-env','json','apply',
      ...(action==='claim'?[]:['at']),...(action==='share'?['expiry']:[]),...(action==='evidence'?['digest']:[])];
    if(!path||extra.length||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    const destination=cloudDestination(v);
    const request={action:action as ReportAction,value:path,revision:v.at,expiry:v.expiry,digest:v.digest};
    const token=process.env[v['token-env']!]?.trim();
    if(!token) throw Error('Set the bearer token in the environment variable named by --token-env.');
    if(action==='evidence'&&v.apply){
      const preview=await reportOperation(destination,token,{...request,apply:false});
      if(v.digest!==preview.digest) throw Error('Review the report and supply its current --digest SHA256.');
    }
    const result=await reportOperation(destination,token,{...request,apply:v.apply??false});
    if(v.json) console.log(JSON.stringify({...result,destination}));
    else {
      console.log((v.apply?'Applied':'Preview')+' · '+action+' · '+destination.origin+' · '+destination.account+'/'+destination.project+'/'+destination.name);
      for(const [key,value] of Object.entries(result)) if(key!=='action'&&key!=='apply'&&value!==undefined) console.log(key+'  '+value);
      if(!v.apply) console.log('To approve, repeat with --apply'+(result.entries===undefined?'':' --digest '+result.digest));
      console.log('No test execution or runner allocation.');
    }
    return 0;
  }
  if(v.expiry!==undefined) throw Error(help);
  if(action==='sources'){
    const allowed=['origin','account','project','token-env','json'];
    const {origin,account,project,'token-env':variable}=v;
    if(path!==undefined||!origin||!account||!project||!variable||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    const {showSources}=await import('./cloud-sources.js');
    return showSources({origin,account,project,'token-env':variable},!!v.json);
  }
  if(action==='review'){
    const allowed=['origin','account','project','name','token-env','test','output','apply','json'];
    if(path!==undefined||!v.test||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    if(v.apply?!v.output?.trim():v.output!==undefined)throw Error('Use --output NEW_REVIEW.json and --apply together.');
    const {managedCommand}=await import('./cloud-run.js');
    return managedCommand(action,path,v,cloudTarget(v));
  }
  const generation=['test','max-calls','authorize-generation'];
  if(action==='compile'||action==='compile-status'){
    const allowed=['origin','account','project','name','token-env','revision','test','output','max-calls','key','json',
      ...(action==='compile'?['apply','authorize-generation']:[])];
    if(path!==undefined||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    if(Boolean(v.apply)!==Boolean(v['authorize-generation']))throw Error('To approve compilation, supply --apply --authorize-generation together.');
    const {origin,account,project,name,'token-env':variable,revision,test,output,key,'max-calls':calls}=v;
    if(!origin||!account||!project||!name||!variable||!revision||!test||!output||!key||!calls||!/^\d+$/.test(calls))throw Error(help);
    const {cloudCompile,showCompilation}=await import('./cloud-compile.js');
    const result=await cloudCompile({origin,account,project,name,'token-env':variable},
      {revision,testId:test,output,maxCalls:Number(calls),key},
      action==='compile-status'?'status':v.apply?'apply':'preview');
    return showCompilation(action,result,!!v.json);
  }
  if(Object.keys(v).some(k=>generation.includes(k)))throw Error(help);
  if(action==='run'&&path&&isJourney(path)){
    const allowed=['origin','account','project','name','region','workers','seconds','public-env','secret-refs','tunnel-refs',
      'base','key','token-env','json','apply','confirm','authorize-load'];
    if(extra.length||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    const {runFile}=await import('./cloud-file.js');
    return runFile(path!,v);
  }
  const runtime=['runtime-origin','runtime-mode','max-decisions','share-evidence'];
  const journeyOptions=[...runtime,'public-env','secret-refs','tunnel-refs','resource-sha256'];
  const managed=[...journeyOptions,'mode','workers','seconds','region','regions','key','confirm','authorize-load'];
  if(action==='register'||action==='run'||action==='cancel'||action==='status'){
    if(v.regions!==undefined&&Object.keys(v).some(k=>journeyOptions.includes(k)))
      throw Error('Use --regions only for load plans without runtime AI, bindings or resources.');
    const allowed=['origin','account','project','name','token-env','json','key',...(action==='status'?[]:['apply']),
      ...(action==='status'?[]:action==='cancel'?['mode','confirm']:action==='run'?['confirm','authorize-load']:[...journeyOptions,'revision','region','regions','workers','seconds','output'])];
    if(extra.length||Object.keys(v).some(k=>!allowed.includes(k)))throw Error(help);
    const {managedCommand,loadManagedReview}=await import('./cloud-run.js');
    // The saved review names the account, project and test. The origin and token never come from a file.
    if((action==='status'||action==='cancel')&&path&&(['origin','account','project','name','token-env'] as const).some(k=>v[k]===undefined)){
      const {destination}=await loadManagedReview(path);
      for(const k of ['account','project','name'] as const)v[k]??=destination[k];
      v.origin??=process.env.MAXOPERF_API_URL||'https://app.maxoperf.com';
      v['token-env']??='MAXOPERF_API_KEY';
    }
    return managedCommand(action,path,v,cloudTarget(v));
  }
  if(Object.keys(v).some(k=>managed.includes(k)))throw Error(help);
  if(extra.length||!['diff','sync','push','pull','upload-results'].includes(action)) throw Error(help);
  const direction=action==='sync'?v.direction??'diff':action;
  if(action!=='sync'&&v.direction!==undefined||action==='sync'&&!['push','pull','diff'].includes(direction)) throw Error(help);
  if(v.at!==undefined){
    if(direction==='push'||!sha.safeParse(v.at).success) throw Error('Use --at with a full revision for pull, diff or upload-results.');
    if(v.apply&&v.revision!==v.at) throw Error('Apply must confirm the selected revision with --revision.');
  }
  if(v.apply&&direction==='diff') throw Error('Diff is read-only. For sync --apply choose --direction push or pull.');
  if(action==='pull'&&path!==undefined||direction!=='pull'&&v.output!==undefined||
      direction!=='push'&&v.base!==undefined||direction!=='upload-results'&&v.digest!==undefined) throw Error(help);
  if(v.apply&&!sha.safeParse(v.revision).success) throw Error('Preview and specify --revision SHA256 to apply.');
  if(v.apply&&direction==='push'&&v.base!=='new'&&!sha.safeParse(v.base).success)
    throw Error('Pass --base new or --base PREVIOUS_SHA256 from the preview.');
  if(v.apply&&direction==='pull'&&!v.output?.trim()) throw Error('Specify --output NEW_DIRECTORY to pull.');
  if(direction==='upload-results'&&!path) throw Error(help);
  const sequence=v['base-sequence'];
  if(sequence!==undefined && (direction!=='push'||!v.apply||v.base==='new'||
      !/^[1-9][0-9]*$/.test(sequence)||!Number.isSafeInteger(Number(sequence))))
    throw Error('Use --base-sequence with the positive sequence from the push preview for an existing project.');
  const cloud=cloudTarget(v);
  const local=direction==='push'||direction==='diff'||action==='sync'?journeyBundle(path??'miniperf.yaml'):null;
  const source=direction==='upload-results'?await localReportSource(path):null;
  const report=source?.report;
  const remote=await cloud.read();
  const base=remote?.summary.revision??'new';
  const revision=(direction==='pull'||report?remote:local)?.summary.revision;
  if(!revision) throw Error('Cloud project not found. Check the destination or push a project first.');
  if(source?.revision&&source.revision!==revision)
    throw Error('Results belong to a different project revision. Review with --at '+source.revision+' or push that project first.');
  if(v.revision!==undefined&&revision!==v.revision) throw Error('Project revision changed. Preview again before applying.');
  const summary={action,direction,...(direction==='push'?{baseSequence:remote?.sequence}:{}),destination:cloud.destination,base,revision,...(v.at?{selectedRevision:v.at}:{}),apply:v.apply??false,startsTest:false};
  function show(detail:ReturnType<typeof manifest> & ReturnType<typeof changes> & {
    sequence?:number;unchanged?:boolean;output?:string;
  } | {
    digest:string;provenance:'external';trusted:false;sequence?:number;consoleUrl?:string;
    transactions:number;steps:number;requests:number;
  }) {
    if(v.json) {
      console.log(JSON.stringify({...summary,...detail}));
      return 0;
    }
    const {origin,account,project,name}=summary.destination;
    console.log((summary.apply?'Applied':'Preview')+' · '+direction+' · '+origin+' · '+account+'/'+project+'/'+name);
    console.log((v.at?'Selected cloud revision  ':'Cloud revision before transfer  ')+base);
    let approve=(v.at?'--at '+v.at+' ':'')+'--apply --revision '+revision;
    if('digest' in detail) {
      console.log('External report · '+detail.transactions+' transactions · '+detail.steps+' steps · '+detail.requests+' requests');
      console.log('Report SHA256  '+detail.digest);
      if(detail.consoleUrl) console.log('Console  '+detail.consoleUrl);
      approve+=' --digest '+detail.digest;
    } else {
      console.log(detail.entry+' · '+revision+(detail.unchanged?' · already in sync':''));
      for(const asset of detail.assets) {
        const marker=detail.added.includes(asset.path)?'+':detail.changed.includes(asset.path)?'~':' ';
        console.log('  '+marker+' '+asset.path+' · '+asset.size+' bytes');
      }
      for(const path of detail.removed) console.log('  - '+path);
      for(const line of bindingLines(detail)) console.log(line);
      if(detail.localReferences.length) console.log('Review local connections · '+detail.localReferences.join(', '));
      if(direction==='push') approve+=' --base '+base+(remote?.sequence?' --base-sequence '+remote.sequence:'');
      if(direction==='pull') {
        if(detail.output) console.log('Output directory  '+JSON.stringify(detail.output));
        else approve+=' --output NEW_DIRECTORY';
      }
    }
    if(detail.sequence!==undefined) console.log('Confirmed sequence  '+detail.sequence);
    if(direction==='diff') console.log('Review changes and preview push or pull before applying.');
    else if(!summary.apply) console.log('To approve, repeat with '+approve);
    console.log('No test execution or runner allocation.');
    return 0;
  }
  if(report) {
    const digest=report.contentSha256;
    if(v.apply&&v.digest!==digest) throw Error('Review the report and supply its current --digest SHA256.');
    const saved=v.apply?await cloud.upload(report,revision):undefined;
    return show({digest,provenance:report.provenance,trusted:report.trusted,sequence:saved?.sequence,consoleUrl:saved?.consoleUrl,
      transactions:report.transaction.count,steps:report.step.count,requests:report.request.count});
  }
  if(direction==='pull'&&remote) {
    if(v.apply) await restoreJourney(remote,v.output!,revision);
    return show({...manifest(remote),...changes(local,remote),output:v.output});
  }
  if(!local) throw Error(help);
  const unchanged=revision===base;
  if(v.apply&&!unchanged&&base!==v.base) throw Error('Revision conflict. Run cloud diff and review the current --base.');
  if(!unchanged&&sequence!==undefined&&Number(sequence)!==remote?.sequence)
    throw Error('Revision conflict. The cloud sequence changed. Preview the push again.');
  const saved=v.apply&&!unchanged
    ?await cloud.push(local,base,sequence?Number(sequence):undefined):undefined;
  return show({...manifest(local),...changes(remote,local),unchanged,sequence:saved?.sequence});
}
