import {decisionFields,decisionGrant,reviewedControls,runtimePolicy} from '../schemas/cloud-controls.js';
import {cloudRegions} from '../schemas/cloud-regions.js';
import {validate} from '../schemas/index.js';
import {readCloudRegions} from './cloud-regions.js';
import {readJson} from './cloud-json.js';
import {cloudCompile} from './cloud-compile.js';
import {cloudSources} from './cloud-sources.js';
import {managedReceipt,captureStatus,cloudCompileSelection,resourceReads} from '../schemas/mcp-cloud.js';
import {createHash} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {cloudTarget,type CloudScope} from './cloud.js';
import {parseTunnelOrigins} from './tunnels.js';
import {parsePublicEnv} from './public-env.js';
import {publish} from './starter.js';

type Cloud=ReturnType<typeof cloudTarget>;
type Options={
  test?:string; mode?:string; key?:string; revision?:string; workers?:string; seconds?:string; region?:string; regions?:string;
  'public-env'?:string; 'secret-refs'?:string; 'tunnel-refs'?:string; 'resource-sha256'?:string;
  'runtime-origin'?:string[]; 'runtime-mode'?:string[]; 'max-decisions'?:string; 'share-evidence'?:boolean;
  output?:string; json?:boolean; apply?:boolean; confirm?:string; 'authorize-load'?:boolean;
};
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const region=z.string().regex(/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/);
const count=z.int().min(1).max(10000);
type Regions=z.infer<typeof cloudRegions>;
function matchesRegions(regions:Regions,first:string,workers:number) {
  return regions[0]?.region===first&&regions.reduce((sum,row)=>sum+row.count,0)===workers;
}
function noJourneyOptions(input:{runtime?:unknown;publicEnv?:unknown;secretRefs?:unknown;tunnelRefs?:unknown;resourceSha256?:unknown}){
  return !input.runtime&&!input.publicEnv&&!input.secretRefs&&!input.tunnelRefs&&!input.resourceSha256;
}
const placement=z.strictObject({
  region,count,runnerSize:z.enum(['s','m','l']),maxDurationMs:z.int().min(1000).max(86400000),
  syncStartSeconds:z.int().min(1).max(86400).optional(),regions:cloudRegions.optional()
}).refine(p=>!p.regions||!!p.syncStartSeconds&&matchesRegions(p.regions,p.region,p.count));
const unique=(values:string[])=>new Set(values).size===values.length;
export type ManagedRuntimePolicy=z.infer<typeof runtimePolicy>;
function runtimeSummary(policy?:ManagedRuntimePolicy){
  if(!policy)return [];
  return ['Runtime AI · '+policy.modes.join(', ')+' · up to '+policy.maxDecisions+' decisions',
    'Share redacted browser evidence or masked HTTP responses for '+policy.origins.join(', ')];
}
function readRuntime(v:Options,workers:number,seconds:number){
  if(!v['runtime-origin']&&!v['runtime-mode']&&v['max-decisions']===undefined&&!v['share-evidence'])return;
  const parsed=runtimePolicy.safeParse({origins:v['runtime-origin'],modes:v['runtime-mode'],
    maxDecisions:number(v['max-decisions'],30,'max-decisions'),shareEvidence:v['share-evidence']});
  if(!parsed.success)throw Error('Supply exact --runtime-origin values, --runtime-mode act, assert or decide, --max-decisions and --share-evidence.');
  if(workers>parsed.data.maxDecisions||seconds>86398)throw Error('Runtime AI requires at least one decision per worker and at most 86398 seconds.');
  return parsed.data;
}
const publicBindings=z.unknown().transform((value,ctx)=>{
  try {return parsePublicEnv(value);}
  catch {
    ctx.addIssue({code:'custom',message:'Invalid public environment'});
    return z.NEVER;
  }
});
// Reference names have the same size, ordering and identifier rules as public bindings.
// Even 32 maximum-length names with fixed-size IDs fit well within the JSON limit.
const secretReferences=publicBindings.refine(refs=>Object.values(refs).every(id=>/^sec-[a-f0-9]{10}$/.test(id)));
function secretSummary(refs?:Record<string,string>){
  return refs?['Cloud secret references · verify each name and ID before approval',JSON.stringify(refs)]:[];
}
// Inspect only plain data properties. Never invoke SDK getters or drop reserved aliases.
function plainKeys(value:unknown){
  if(!value||typeof value!=='object'||Array.isArray(value))throw Error();
  const prototype=Object.getPrototypeOf(value);
  if(prototype!==Object.prototype&&prototype!==null)throw Error();
  const keys=Object.keys(value);
  if(keys.length!==Reflect.ownKeys(value).length)throw Error();
  return keys;
}
type TunnelReference={id:string,origin:string,tokenSecretId?:string};
const tunnelReferences=z.unknown().transform((value,ctx):Record<string,TunnelReference>=>{
  try {
    const names=plainKeys(value);
    if(names.length>32)throw Error();
    const ids=new Map<string,string>(),tokens=new Map<string,string>();
    const origins=parseTunnelOrigins(Object.fromEntries(names.map(name=>{
      const ref=Object.getOwnPropertyDescriptor(value,name)?.value;
      const keys=plainKeys(ref),token=Object.getOwnPropertyDescriptor(ref,'tokenSecretId')?.value;
      if(keys.length!==(keys.includes('tokenSecretId')?3:2))throw Error();
      if(keys.includes('tokenSecretId')){
        // The alias doubles as the worker's secret binding name.
        if(typeof token!=='string'||!/^sec-[a-f0-9]{10}$/.test(token)||!/^[A-Za-z_]\w{0,63}$/.test(name))throw Error();
        tokens.set(name,token);
      }
      const id=Object.getOwnPropertyDescriptor(ref,'id')?.value;
      const origin=Object.getOwnPropertyDescriptor(ref,'origin')?.value;
      if(typeof id!=='string'||!/^tun-[a-f0-9]{10}$/.test(id))throw Error();
      ids.set(name,id);
      return [name,origin] as const;
    })));
    return Object.fromEntries(Object.entries(origins).map(([name,origin])=>
      [name,{id:ids.get(name)!,origin,...(tokens.has(name)&&{tokenSecretId:tokens.get(name)!})}] as const));
  } catch {
    ctx.addIssue({code:'custom',message:'Invalid managed tunnel references'});
    return z.NEVER;
  }
});
function tunnelSummary(refs?:z.infer<typeof tunnelReferences>){
  return refs?['Cloud tunnels · verify each alias, ID and HTTPS origin before sending traffic',JSON.stringify(refs)]:[];
}
export const publicWarning='Public environment values are visible in plaintext in the cloud and review file. Never include secrets.';
function publicSummary(values?:Record<string,string>){
  return values?[publicWarning,JSON.stringify(values)]:[];
}
function validResource(options:{resourceSha256?:string;tunnelRefs?:object;runtime?:unknown;secretRefs?:unknown},workers:number){
  const token=Object.values(options.tunnelRefs??{}).some(ref=>!!(ref as TunnelReference).tokenSecretId);
  return options.resourceSha256===undefined?!token:(
    workers===1&&!!options.tunnelRefs&&!options.runtime&&!options.secretRefs
  );
}
const reviewedTest=z.strictObject({
  runtime:runtimePolicy.refine(p=>!p.modes.includes('decide')).optional(),
  decisionGrant:decisionGrant.optional(),controls:reviewedControls.optional(),syncStartRequired:z.boolean().optional(),
  publicEnv:publicBindings.optional(),secretRefs:secretReferences.optional(),tunnelRefs:tunnelReferences.optional(),
  resourceSha256:hash.optional(),resourceReads:resourceReads.optional(),
  revision:hash,proof:hash,testId:z.string().regex(/^tst-[a-f0-9]{10}$/),
  name:z.string(),users:count,count,placement,estimatedVuHours:z.number().nonnegative(),
  browsers:z.array(z.enum(['chrome','chromium','firefox','webkit','edge'])).max(5)
}).refine(r=>{
  const policy=r.decisionGrant??r.runtime;
  if(r.controls){
    if(!decisionFields.safeParse(r).success)return false;
  }else if(r.decisionGrant||r.syncStartRequired!==undefined)return false;
  return (!policy||(!r.secretRefs&&r.count<=policy.maxDecisions&&(r.count>1)===!!r.placement.syncStartSeconds&&
      r.placement.maxDurationMs<=86398000&&(r.browsers.length>0||!policy.modes.includes('act'))))&&
    r.count===r.placement.count&&r.users>=r.count&&(r.count===1||!!r.placement.syncStartSeconds)&&
    Math.abs(r.estimatedVuHours-r.users*r.placement.maxDurationMs/3600000)<1e-8&&
    (!r.placement.regions||!r.browsers.length&&noJourneyOptions({...r,runtime:policy}))&&
    validResource({...r,runtime:policy},r.count);
})
  .refine(r=>!r.resourceReads||(
    !!r.resourceSha256&&unique(r.resourceReads.map(read=>read.name))&&
    r.resourceReads.every(read=>Object.hasOwn(r.tunnelRefs??{},read.tunnel))
  ));
function reviewVersion(test:z.infer<typeof reviewedTest>){
  return test.controls?'1.1.0' as const:'1.0.0' as const;
}
const file=z.strictObject({schemaVersion:z.enum(['1.0.0','1.1.0']),destination:z.strictObject({
  origin:z.string(),account:z.string(),project:z.string(),name:z.string()
}),test:reviewedTest}).refine(r=>r.schemaVersion===reviewVersion(r.test));
const receipt=z.strictObject({replayed:z.boolean(),runId:z.string().regex(/^run-[a-f0-9]{10}$/),status:z.string().regex(/^[a-z_]{1,48}$/)});

const registration=z.strictObject({
  /** Ordered AWS placement for portable load plans. The first region and total worker count must match region and workers. */
  regions:cloudRegions.optional(),
  revision:hash,region,workers:count,seconds:z.int().min(1).max(86400),key:z.string(),runtime:runtimePolicy.optional(),
  /** Public values are visible in plaintext. Never pass secrets. Review together with the evidence policy when using runtime AI. */
  publicEnv:publicBindings.optional(),
  /** Map journey secret names to MaxoPerf secret IDs only. Unavailable with runtime AI. */
  secretRefs:secretReferences.optional(),
  /** Map tunnel aliases to MaxoPerf tunnel IDs and exact HTTPS origins. Approve AI origins separately in runtime.origins. */
  tunnelRefs:tunnelReferences.optional(),
  /** Pin a reviewed tunnel resource by SHA-256 for a single worker without runtime AI or secret references. */
  resourceSha256:hash.optional()
}).refine(r=>!r.runtime||(!r.secretRefs&&r.workers<=r.runtime.maxDecisions&&r.seconds<=86398))
  .refine(r=>!r.regions||matchesRegions(r.regions,r.region,r.workers)&&noJourneyOptions(r))
  .refine(r=>validResource(r,r.workers));
export type ManagedRegistration=z.infer<typeof registration>;
export type ManagedReview=z.infer<typeof file>;
export type ManagedCancelMode='graceful'|'kill';
export type ManagedCancelApproval={key:string;mode:ManagedCancelMode;confirm:string};
export type ManagedApproval={key:string;confirm:string;authorizeLoad:true};
export type ManagedScope=Omit<CloudScope,'token-env'> & {tokenEnv:string};

type ReviewedOptions=Pick<ManagedRegistration,'runtime'|'publicEnv'|'secretRefs'|'tunnelRefs'|'resourceSha256'>;
type ReviewMetadata=Pick<ManagedReview['test'],'decisionGrant'|'controls'|'syncStartRequired'>;
export function controlDetails({controls,syncStartRequired}:ReviewMetadata){
  if(!controls)return [];
  return ['AI controls v'+controls.controlVersion+' · '+controls.target+' · '+controls.driver+
    ' · '+controls.nodes.length+' controls · peak demand '+controls.demand+' decisions',
    'Synchronized start · '+(syncStartRequired?'required':'not required')];
}
export function optionSummary(options:ReviewedOptions & ReviewMetadata & Pick<ManagedReview['test'],'resourceReads'>){
  const {publicEnv,secretRefs,tunnelRefs,resourceSha256,resourceReads:reads,controls}=options;
  const runtime=options.decisionGrant??options.runtime;
  return [...runtimeSummary(runtime),...controlDetails(options),
    ...(controls?['Control SHA-256 · '+controls.controlSha256,...controls.nodes.map(node=>JSON.stringify(node))]:[]),
    ...publicSummary(publicEnv),...secretSummary(secretRefs),...tunnelSummary(tunnelRefs),
    ...(resourceSha256?['Resource SHA-256 · '+resourceSha256]:[]),
    ...(reads??[]).map(({name,version,tunnel,worker,evidence})=>
      'Resource read · '+name+' v'+version+' via '+tunnel+' · '+worker+' static worker call site'+(worker===1?'':'s')+' · '+evidence+' evidence call sites'),
    ...(runtime&&tunnelRefs?['Tunnel bindings grant no additional runtime AI origins or evidence permissions.']:[])];
}
export function reviewedOptions({decisionGrant,runtime=decisionGrant,publicEnv,secretRefs,tunnelRefs,resourceSha256}:ReviewedOptions & ReviewMetadata){
  return {...(runtime&&{runtime}),...(publicEnv&&{publicEnv}),...(secretRefs&&{secretRefs}),...(tunnelRefs&&{tunnelRefs}),
    ...(resourceSha256!==undefined&&{resourceSha256})};
}

function requestKey(key:unknown):asserts key is string {
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(key))
    throw Error('Supply --key with 8 to 128 letters, digits, underscores or dashes. Reuse it for retries.');
}

export type ManagedCompilation=z.infer<typeof cloudCompileSelection>;
export type ManagedGenerationApproval={confirm:string;authorizeGeneration:true};

/** Scope a session to a trusted MaxoPerf destination, independent of review file contents. */
export function managedJourneys(scope:ManagedScope,signal?:AbortSignal) {
  const {origin,account,project,name,tokenEnv}=scope;
  const destination={origin,account,project,name,'token-env':tokenEnv};
  const operations=client(cloudTarget(destination,signal));
  async function sources(){
    const history=await cloudSources(destination,signal);
    return history.sources.filter(source=>source.name===name);
  }
  async function previewCompilation(input:ManagedCompilation){
    const plan=await cloudCompile(destination,input,'preview',signal);
    const confirm=createHash('sha256').update(JSON.stringify(['miniperf-compile-v1',plan])).digest('hex');
    return {...plan,confirm};
  }
  async function compile(input:ManagedCompilation,approval:ManagedGenerationApproval){
    // Use the parsed copy on both sides of the await. Never submit mutable caller data after review.
    const selection=cloudCompileSelection.parse(input);
    const plan=await previewCompilation(selection);
    if(approval?.authorizeGeneration!==true||approval.confirm!==plan.confirm)
      throw Error('Approve the exact source revision, destination, test, request key and compiler call limit.');
    return cloudCompile(destination,selection,'apply',signal);
  }
  function compilationStatus(input:ManagedCompilation){
    return cloudCompile(destination,input,'status',signal);
  }
  return {...operations,sources,previewCompilation,compile,compilationStatus};
}

function client({destination,submit,cancelRun,readReview}:Cloud) {
  const {name}=destination;
  async function register(input:ManagedRegistration):Promise<ManagedReview> {
    const parsed=registration.safeParse(input);
    if(!parsed.success)throw Error('Invalid MiniPerf registration. Check revision, region, workers, seconds, key, runtime policy, public environment, secret and tunnel references. Ordered regions require a load plan without journey options, a matching first region and total worker count. Secret references cannot be combined with runtime AI. A resourceSha256 requires 64 lowercase hex characters, tunnel references, one worker and no runtime AI or secret references.');
    const {workers,seconds,key,region,revision,runtime,publicEnv,secretRefs,tunnelRefs}=parsed.data;
    requestKey(key);
    const requested=placementFor(region,workers,seconds,parsed.data.regions);
    const result=reviewedTest.safeParse(await submit('tests',key,{name,revision,placement:requested,...reviewedOptions(parsed.data)}));
    if(!result.success||result.data.name!==name||result.data.revision!==revision||
       !isDeepStrictEqual(result.data.decisionGrant??result.data.runtime,runtime)||!isDeepStrictEqual(result.data.publicEnv,publicEnv)||
       !isDeepStrictEqual(result.data.secretRefs,secretRefs)||!isDeepStrictEqual(result.data.tunnelRefs,tunnelRefs)||
       result.data.resourceSha256!==parsed.data.resourceSha256||
       !isDeepStrictEqual({...result.data.placement,runnerSize:'s'},requested))
      throw Error('Registration receipt mismatch. Verify the destination before retrying with the same key.');
    return {schemaVersion:reviewVersion(result.data),destination:{...destination},test:result.data};
  }

  /** Recover the current registration for a separate, explicitly approved launch. */
  async function review(testId:string):Promise<ManagedReview>{
    const result=reviewedTest.safeParse(await readReview(testId));
    if(!result.success||result.data.testId!==testId||result.data.name!==name)
      throw Error('Invalid MiniPerf review response. Check the destination, name and test ID.');
    return {schemaVersion:reviewVersion(result.data),destination:{...destination},test:result.data};
  }

  function preview(input:unknown,key:string) {
    requestKey(key);
    const parsed=file.safeParse(input);
    if(!parsed.success||validate('cloud-review-file',parsed.data.schemaVersion,input).length)throw Error('Invalid MiniPerf review. Register the revision first.');
    const review=parsed.data;
    if(!isDeepStrictEqual(review.destination,destination)||review.test.name!==name)
      throw Error('Review destination mismatch. Check origin, account, project and name.');
    const confirm=createHash('sha256').update(JSON.stringify(['miniperf-launch-v1',review,key])).digest('hex');
    return {...review,key,confirm};
  }

  function reviewedFields(test:ManagedReview['test']){
    const {revision,testId,placement,users,proof}=test;
    return {testId,name,revision,placement,users,proof,...reviewedOptions(test)};
  }

  /** Read an existing receipt only. Never submit an approval or reserve workers. */
  async function status(input:unknown,key:string){
    return lookup(preview(input,key).test,key);
  }
  async function lookup(test:ManagedReview['test'],key:string){
    const result=z.strictObject({receipt:managedReceipt,capture:captureStatus.nullable()})
      .safeParse(await submit('receipts',key,reviewedFields(test)));
    if(!result.success)throw Error('Invalid MiniPerf receipt response. Retry the status check with the same review and key.');
    const {receipt,capture}=result.data;
    return {...receipt,...(receipt.found && capture && {miniPerfCaptureStatus:capture}),startsTest:false as const};
  }

  async function launch(input:unknown,{key,confirm,authorizeLoad}:ManagedApproval) {
    const plan=preview(input,key);
    if(authorizeLoad!==true||confirm!==plan.confirm)
      throw Error('Review this destination, load and request key, then supply the exact --confirm digest and --authorize-load.');
    if(plan.test.controls){
      const current=await review(plan.test.testId);
      if(!isDeepStrictEqual(current.test,plan.test))
        throw Error('The saved review differs from the current registration review. Retrieve the review and approve it again.');
    }
    const {testId,...fields}=reviewedFields(plan.test);
    const result=receipt.safeParse(await submit('runs',key,{
      testId,engineKind:'miniperf',
      miniPerf:{projectId:destination.project,...fields,authorized:true}
    }));
    if(!result.success)throw Error('Run receipt unconfirmed. Check cloud status with the same review and key before retrying.');
    return {startsTest:!result.data.replayed,...result.data};
  }

  async function previewCancel(input:unknown,key:string,mode:ManagedCancelMode='graceful'){
    if(mode!=='graceful'&&mode!=='kill')throw Error('Choose a cancellation mode of graceful or kill.');
    const plan=preview(input,key);
    const current=await lookup(plan.test,key);
    if(!current.found)throw Error('Receipt not found. The launch may still be pending. Check cloud status again.');
    const confirm=createHash('sha256').update(JSON.stringify(['miniperf-cancel-v1',plan.confirm,current.runId,mode])).digest('hex');
    return {found:current.found,runId:current.runId,status:current.status,startsTest:current.startsTest,mode,confirm};
  }

  async function cancel(input:unknown,{key,mode,confirm}:ManagedCancelApproval){
    const plan=await previewCancel(input,key,mode);
    if(confirm!==plan.confirm)throw Error('Preview cancellation again and supply the matching --confirm digest.');
    const result=receipt.omit({replayed:true}).safeParse(await cancelRun(plan.runId,plan.mode));
    if(!result.success||result.data.runId!==plan.runId)
      throw Error('Cancellation unconfirmed. Check cloud status before retrying.');
    return {...result.data,mode:plan.mode,startsTest:false as const};
  }

  return {register,review,preview,launch,status,previewCancel,cancel};
}

function testSummary(test:ManagedReview['test'],key?:string){
  const {revision,testId,placement:target,users,browsers,estimatedVuHours}=test;
  return ['Test '+testId+' · '+revision,...(key?['Request key '+key]:[]),
    users+' users · '+target.count+' '+target.runnerSize+' workers in '+placementLabel(target)+' · up to '+target.maxDurationMs/1000+'s',
    ...regionSummary(target),
    (browsers.join(', ')||'HTTP')+' · '+estimatedVuHours.toFixed(4)+' VU-hours estimated',
    ...optionSummary(test)];
}

function placementLabel(target:{region:string;regions?:Regions}) {
  return target.regions?target.regions.length+' AWS regions':target.region;
}
function regionSummary(target:{regions?:Regions;syncStartSeconds?:number}){
  if(!target.regions)return [];
  return [
    ...target.regions.map(({region,count,weight})=>region+' · '+count+' worker'+(count===1?'':'s')+' · weight '+weight),
    'Synchronized start · '+target.syncStartSeconds+'s'
  ];
}

export function placementFor(region:string,workers:number,seconds:number,regions?:Regions) {
  return {region,count:workers,maxDurationMs:seconds*1000,runnerSize:'s',...(workers>1?{syncStartSeconds:30}:{}),
    ...(regions&&{regions})};
}

async function registrationTarget(v:Options) {
  if(v.regions===undefined){
    if(!v.region||!region.safeParse(v.region).success)throw Error('Supply --region and --workers or --regions JSON|@FILE.');
    return {region:v.region,workers:number(v.workers,10000,'workers')};
  }
  if(v.region!==undefined||v.workers!==undefined)
    throw Error('Use --regions instead of --region and --workers.');
  const regions=await readCloudRegions(v.regions);
  return {region:regions[0]!.region,workers:regions.reduce((sum,row)=>sum+row.count,0),regions};
}

export function reviewJson(review:ManagedReview){
  // The inspected control tree can approach the 64 KiB file limit before indentation.
  const json=JSON.stringify(review,null,review.test.controls?0:2)+'\n';
  if(Buffer.byteLength(json)>65536)throw Error('Review file exceeds 64 KiB.');
  return json;
}
export async function loadManagedReview(path:string) {
  try {return file.parse(await readJson(path));}
  catch {throw Error('Missing or invalid MiniPerf review file. Register the revision first.');}
}
export async function loadPublicEnv(path:string){
  try {return parsePublicEnv(await readJson(path));}
  catch {throw Error('Supply --public-env with a JSON file of 1–32 nonsecret string bindings, up to 4096 bytes of compact JSON.');}
}
export async function loadSecretRefs(path:string){
  try {return secretReferences.parse(await readJson(path));}
  catch {throw Error('Supply --secret-refs with a JSON map of 1–32 names to MaxoPerf secret IDs such as sec-0123456789. Never include secret values.');}
}
export async function loadTunnelRefs(path:string){
  try {return tunnelReferences.parse(await readJson(path));}
  catch {throw Error('Supply --tunnel-refs with a JSON map of 1–32 aliases to objects with a tunnel id and exact HTTPS origin.');}
}
function number(input:string|undefined,max:number,option:string) {
  if(!input||!/^\d+$/.test(input)||Number(input)<1||Number(input)>max)
    throw Error('Supply --'+option+' from 1 to '+max+'.');
  return Number(input);
}

export async function managedCommand(action:'register'|'review'|'run'|'status'|'cancel',path:string|undefined,v:Options,cloud:Cloud) {
  const {destination}=cloud;
  const sdk=client(cloud);
  const {name,origin,account,project}=destination;
  const key=v.key;
  const show=(fields:Record<string,unknown>,lines:string[])=>{
    if(v.json)console.log(JSON.stringify({schemaVersion:'1.0.0',action,destination,key,...fields}));
    else console.log([origin+' · '+account+'/'+project+'/'+name,...lines].join('\n'));
    return 0;
  };
  if(action==='review'){
    const review=await sdk.review(v.test!);
    const saved=review.test;
    if(saved.publicEnv&&v.json)console.error(publicWarning);
    if(v.apply)await publish(v.output!,reviewJson(review));
    return show({schemaVersion:review.schemaVersion,startsTest:false,apply:!!v.apply,test:saved,output:v.output},[
      ...testSummary(saved),
      v.apply?'Saved '+JSON.stringify(v.output)+'. Preview cloud run with a new --key.':
        'Repeat with --output NEW_REVIEW.json --apply to save a local review. No load will start.'
    ]);
  }
  requestKey(key);
  if(action==='register'){
    if(path!==undefined||!v.revision||!hash.safeParse(v.revision).success||!v.output?.trim())
      throw Error('Supply --revision SHA256, --region and --workers or --regions JSON|@FILE, --seconds and --output REVIEW.json.');
    const target=await registrationTarget(v);
    const {workers}=target,seconds=number(v.seconds,86400,'seconds');
    const requested=placementFor(target.region,workers,seconds,target.regions);
    const runtime=readRuntime(v,workers,seconds);
    if(runtime&&v['secret-refs']!==undefined)throw Error('Cannot combine --secret-refs with runtime AI.');
    const tunnelRefs=v['tunnel-refs']===undefined?undefined:await loadTunnelRefs(v['tunnel-refs']);
    const secretRefs=v['secret-refs']===undefined?undefined:await loadSecretRefs(v['secret-refs']);
    const publicEnv=v['public-env']===undefined?undefined:await loadPublicEnv(v['public-env']);
    if(publicEnv&&(v.apply||v.json))console.error(publicWarning);
    const resourceSha256=v['resource-sha256'];
    const options=reviewedOptions({runtime,publicEnv,secretRefs,tunnelRefs,resourceSha256});
    if(resourceSha256!==undefined&&(!hash.safeParse(resourceSha256).success||!validResource(options,workers)))
      throw Error('Supply --resource-sha256 as 64 lowercase hex characters with --tunnel-refs, --workers 1 and no runtime AI or --secret-refs.');
    const body={name,revision:v.revision,placement:requested,...options};
    if(!v.apply)return show({startsTest:false,apply:false,...body},[
      'Register '+v.revision+' · '+workers+' workers in '+placementLabel(requested)+' · '+seconds+'s',
      ...regionSummary(requested),
      ...optionSummary(options),
      'Repeat with --apply to save the test and review file. No load will start.'
    ]);
    const review=await sdk.register({key,...target,revision:v.revision,seconds,...options});
    const saved=review.test;
    try {await publish(v.output,reviewJson(review));}
    catch {throw Error('Registered '+saved.testId+' but could not save the review. Repeat with the same key and a new --output path.');}
    return show({schemaVersion:review.schemaVersion,startsTest:false,apply:true,test:saved,output:v.output},[
      'Registered '+saved.testId+' · '+saved.users+' users · '+saved.estimatedVuHours.toFixed(4)+' VU-hours estimated',
      ...regionSummary(saved.placement),...optionSummary(saved),
      'No load started. Preview cloud run with '+JSON.stringify(v.output)+' and a new --key.'
    ]);
  }
  if(!path)throw Error('Supply a review file from cloud register.');
  const review=await loadManagedReview(path);
  if(action==='cancel'){
    const mode=v.mode??'graceful';
    if(mode!=='graceful'&&mode!=='kill')throw Error('Choose --mode graceful or kill.');
    if(v.apply){
      if(!v.confirm)throw Error('Preview cancellation first and supply --confirm.');
      const result=await sdk.cancel(review,{key,mode,confirm:v.confirm});
      return show({apply:true,...result},['Cancellation response for '+result.runId+' · '+result.status,
        'Check cloud status with the same review and key until the run is terminal.']);
    }
    if(v.confirm!==undefined)throw Error('Use --confirm only with --apply.');
    const plan=await sdk.previewCancel(review,key,mode);
    return show({apply:false,...plan},['Cancel '+plan.runId+' · '+plan.status+' · '+mode,
      mode==='kill'?'Force stop may lose in-flight results.':'Request a graceful shutdown.',
      'To approve, repeat with --apply --confirm '+plan.confirm]);
  }
  if(action==='status'){
    const result=await sdk.status(review,key);
    const capture=result.miniPerfCaptureStatus;
    const descriptions={
      enabled:'enabled for supported failed exchanges',
      disabled:'off for this run',
      image_unavailable:'unavailable on this runner image',
      unknown:'historical setting unknown',
    };
    return show(result,[result.found?'Run '+result.runId+' · '+result.status:
      'Receipt not found. The launch may still be pending. Check again with the same key.',
      ...(capture?['Error body capture: '+descriptions[capture]]:[])]);
  }
  const {confirm}=sdk.preview(review,key);
  if(!v.apply){
    if(v.confirm!==undefined||v['authorize-load'])throw Error('Preview first without approval options.');
    return show({schemaVersion:review.schemaVersion,apply:false,startsTest:false,test:review.test,confirm},[
      ...testSummary(review.test,key),
      'Verify every target, permission and the billable load. To approve, repeat with --apply --confirm '+confirm+' --authorize-load'
    ]);
  }
  if(!v['authorize-load']||!v.confirm)throw Error('Supply the reviewed --confirm digest and --authorize-load.');
  const result=await sdk.launch(review,{key,confirm:v.confirm,authorizeLoad:true});
  return show({apply:true,...result},[(result.replayed?'Existing run ':'Accepted ')+result.runId+' · '+result.status+' · request key '+key,
    'Check progress with cloud status using the same review file, destination and key.']);
}
