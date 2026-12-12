import {createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {z} from 'zod';
import {cloudTarget,type CloudScope} from './cloud.js';
import {publish} from './starter.js';

type Cloud=ReturnType<typeof cloudTarget>;
type Options={
  key?:string; revision?:string; workers?:string; seconds?:string; region?:string;
  output?:string; json?:boolean; apply?:boolean; confirm?:string; 'authorize-load'?:boolean;
};
const hash=z.string().regex(/^[a-f0-9]{64}$/);
const region=z.string().regex(/^[a-z][a-z0-9-]{1,61}[a-z0-9]$/);
const count=z.int().min(1).max(10000);
const placement=z.strictObject({
  region,count,runnerSize:z.enum(['s','m','l']),maxDurationMs:z.int().min(1000).max(86400000),
  syncStartSeconds:z.int().min(1).max(86400).optional()
});
const test=z.strictObject({
  revision:hash,proof:hash,testId:z.string().regex(/^tst-[a-f0-9]{10}$/),
  name:z.string(),users:count,count,placement,estimatedVuHours:z.number().nonnegative(),
  browsers:z.array(z.enum(['chrome','chromium','firefox','webkit','edge'])).max(5)
}).refine(r=>r.count===r.placement.count&&r.users>=r.count&&(r.count===1||!!r.placement.syncStartSeconds)
  &&Math.abs(r.estimatedVuHours-r.users*r.placement.maxDurationMs/3600000)<1e-8);
const file=z.strictObject({schemaVersion:z.literal('1.0.0'),destination:z.strictObject({
  origin:z.string(),account:z.string(),project:z.string(),name:z.string()
}),test});
const receipt=z.strictObject({replayed:z.boolean(),runId:z.string().regex(/^run-[a-f0-9]{10}$/),status:z.string().regex(/^[a-z_]{1,48}$/)});

const registration=z.strictObject({
  revision:hash,region,workers:count,seconds:z.int().min(1).max(86400),key:z.string()
});
export type ManagedRegistration=z.infer<typeof registration>;
export type ManagedReview=z.infer<typeof file>;
export type ManagedApproval={key:string;confirm:string;authorizeLoad:true};
export type ManagedScope=Omit<CloudScope,'token-env'> & {tokenEnv:string};

function requestKey(key:unknown):asserts key is string {
  if(typeof key!=='string'||!/^[A-Za-z0-9_-]{8,128}$/.test(key))
    throw Error('Supply --key with 8 to 128 letters, digits, underscores or dashes. Reuse it for retries.');
}

/** Scope a session to a trusted MaxoPerf destination, independent of review file contents. */
export function managedJourneys(scope:ManagedScope,signal?:AbortSignal) {
  const {origin,account,project,name,tokenEnv}=scope;
  return client(cloudTarget({origin,account,project,name,'token-env':tokenEnv},signal));
}

function client({destination,submit}:Cloud) {
  const {name}=destination;
  async function register(input:ManagedRegistration):Promise<ManagedReview> {
    const parsed=registration.safeParse(input);
    if(!parsed.success)throw Error('Invalid MiniPerf registration. Check revision, region, workers, seconds and key.');
    const {workers,seconds,key,region,revision}=parsed.data;
    requestKey(key);
    const requested=placementFor(region,workers,seconds);
    const result=test.safeParse(await submit('tests',key,{name,revision,placement:requested}));
    if(!result.success||result.data.name!==name||result.data.revision!==revision||
       !isDeepStrictEqual({...result.data.placement,runnerSize:'s'},requested))
      throw Error('Registration receipt mismatch. Verify the destination before retrying with the same key.');
    return {schemaVersion:'1.0.0',destination:{...destination},test:result.data};
  }

  function preview(input:unknown,key:string) {
    requestKey(key);
    const parsed=file.safeParse(input);
    if(!parsed.success)throw Error('Invalid MiniPerf review. Register the revision first.');
    const review=parsed.data;
    if(!isDeepStrictEqual(review.destination,destination)||review.test.name!==name)
      throw Error('Review destination mismatch. Check origin, account, project and name.');
    const confirm=createHash('sha256').update(JSON.stringify(['miniperf-launch-v1',review,key])).digest('hex');
    return {...review,key,confirm};
  }

  async function launch(input:unknown,{key,confirm,authorizeLoad}:ManagedApproval) {
    const plan=preview(input,key);
    if(authorizeLoad!==true||confirm!==plan.confirm)
      throw Error('Review this destination, load and request key, then supply the exact --confirm digest and --authorize-load.');
    const {revision,testId,placement,users,proof}=plan.test;
    const result=receipt.safeParse(await submit('runs',key,{name,revision,testId,placement,users,proof,authorized:true}));
    if(!result.success)throw Error('Run receipt unconfirmed. Retry with exactly the same request key and review.');
    return {startsTest:!result.data.replayed,...result.data};
  }

  return {register,preview,launch};
}

function placementFor(region:string,workers:number,seconds:number) {
  return {region,count:workers,maxDurationMs:seconds*1000,runnerSize:'s',...(workers>1?{syncStartSeconds:30}:{})};
}

async function load(path:string) {
  try {
    const fd=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    try {
      const info=await fd.stat();
      if(!info.isFile()||info.size>65536)throw Error();
      const bytes=Buffer.alloc(info.size+1);
      const {bytesRead}=await fd.read(bytes,0,bytes.length,0);
      if(bytesRead!==info.size)throw Error();
      return file.parse(JSON.parse(bytes.subarray(0,bytesRead).toString('utf8')));
    } finally {await fd.close();}
  } catch {throw Error('Missing or invalid MiniPerf review file. Register the revision first.');}
}
function number(input:string|undefined,max:number,option:string) {
  if(!input||!/^\d+$/.test(input)||Number(input)<1||Number(input)>max)
    throw Error('Supply --'+option+' from 1 to '+max+'.');
  return Number(input);
}

export async function managedCommand(action:'register'|'run',path:string|undefined,v:Options,cloud:Cloud) {
  const {destination}=cloud;
  const sdk=client(cloud);
  const {name,origin,account,project}=destination;
  const key=v.key;
  requestKey(key);
  const show=(fields:Record<string,unknown>,lines:string[])=>{
    if(v.json)console.log(JSON.stringify({schemaVersion:'1.0.0',action,destination,key,...fields}));
    else console.log([origin+' · '+account+'/'+project+'/'+name,...lines].join('\n'));
    return 0;
  };
  if(action==='register'){
    if(path!==undefined||!v.revision||!hash.safeParse(v.revision).success||!v.region||!region.safeParse(v.region).success||!v.output?.trim())
      throw Error('Supply --revision SHA256, --region, --workers, --seconds and --output REVIEW.json.');
    const workers=number(v.workers,10000,'workers'), seconds=number(v.seconds,86400,'seconds');
    const requested=placementFor(v.region,workers,seconds);
    const body={name,revision:v.revision,placement:requested};
    if(!v.apply)return show({startsTest:false,apply:false,...body},[
      'Register '+v.revision+' · '+workers+' workers in '+v.region+' · '+seconds+'s',
      'Repeat with --apply to save the test and review file. No load will start.'
    ]);
    const review=await sdk.register({key,region:v.region,revision:v.revision,workers,seconds});
    const saved=review.test;
    try {await publish(v.output,JSON.stringify(review,null,2)+'\n');}
    catch {throw Error('Registered '+saved.testId+' but could not save the review. Repeat with the same key and a new --output path.');}
    return show({startsTest:false,apply:true,test:saved,output:v.output},[
      'Registered '+saved.testId+' · '+saved.users+' users · '+saved.estimatedVuHours.toFixed(4)+' VU-hours estimated',
      'No load started. Preview cloud run with '+JSON.stringify(v.output)+' and a new --key.'
    ]);
  }
  if(!path)throw Error('Supply a review file from cloud register.');
  const review=await load(path);
  const {confirm}=sdk.preview(review,key);
  const {revision,testId,placement:target,users,browsers,estimatedVuHours}=review.test;
  if(!v.apply){
    if(v.confirm!==undefined||v['authorize-load'])throw Error('Preview first without approval options.');
    return show({apply:false,startsTest:false,test:review.test,confirm},[
      'Test '+testId+' · '+revision,'Request key '+key,
      users+' users · '+target.count+' '+target.runnerSize+' workers in '+target.region+' · up to '+target.maxDurationMs/1000+'s',
      (browsers.join(', ')||'HTTP')+' · '+estimatedVuHours.toFixed(4)+' VU-hours estimated',
      'Verify every target, permission and the billable load. To approve, repeat with --apply --confirm '+confirm+' --authorize-load'
    ]);
  }
  if(!v['authorize-load']||!v.confirm)throw Error('Supply the reviewed --confirm digest and --authorize-load.');
  const result=await sdk.launch(review,{key,confirm:v.confirm,authorizeLoad:true});
  return show({apply:true,...result},[(result.replayed?'Existing run ':'Accepted ')+result.runId+' · '+result.status+' · request key '+key]);
}
