/** Stored MaxoPerf reports: anonymous upload and claim, public links and redacted evidence. */
import {fetch} from '../fetch.js';
import {createHash} from 'node:crypto';
import {chmod,mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {readEvidence,redactEvidenceText} from '../evidence.js';
import {redactResultText} from '../ldjson.js';
import {anonymousLimits,localReportSource,type ExternalReport} from '../journey/local-report.js';
import {HostedClient,HostedError} from './provider.js';

type Row=Record<string,unknown>;
/** Revision of a report uploaded without project source. */
export const noSourceRevision='0'.repeat(64);
export const shareExpiries=['1day','2weeks','1month','1year'];
const hash=/^[a-f0-9]{64}$/;
const sha=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
/** A URL from the server is printed only when it is a plain web address. */
export const webUrl=(value:unknown)=>typeof value==='string'&&/^https?:\/\/[^\s"'<>\x00-\x1f\x7f-\x9f]{1,2048}$/.test(value)?value:undefined;

function claimFile(digest:string,env=process.env) {
  return join(env.XDG_STATE_HOME||join(env.HOME||homedir(),'.local','state'),'miniperf','claims',digest+'.json');
}

/** Upload without an account. The claim token is kept readable by this user only. */
export async function uploadAnonymous(api:string,report:ExternalReport,timeoutMs:number,say:(message:string)=>void) {
  const body=JSON.stringify({payload:report});
  if(report.buckets.length>anonymousLimits.buckets||Buffer.byteLength(JSON.stringify(report))>anonymousLimits.bytes)
    throw Error('Anonymous reports are limited to 2 MiB and 10,000 buckets. Set MAXOPERF_API_KEY to upload this one.');
  for(let attempt=0;;attempt++) {
    const response=await fetch(api+'/v1/public/miniperf/reports',{method:'POST',redirect:'error',signal:AbortSignal.timeout(timeoutMs),
      headers:{'Content-Type':'application/json'},body});
    if(response.status===429) {
      await response.body?.cancel();
      const header=response.headers.get('retry-after'),seconds=Number(header);
      const wait=header&&Number.isFinite(seconds)?Math.max(0,Math.ceil(seconds)):undefined;
      // A short wait is worth it; a quota measured in hours is not.
      if(wait!==undefined&&wait<=60&&attempt<2) {
        say(`MaxoPerf: upload limit reached; retrying in ${wait} s.`);
        await new Promise(resolve=>setTimeout(resolve,wait*1000));
        continue;
      }
      throw Error(`Anonymous upload limit reached${wait===undefined?'':`; retry after ${wait} s`}. The results are kept locally. Set MAXOPERF_API_KEY to upload without this limit.`);
    }
    if(!response.ok) {await response.body?.cancel();throw Error(`Anonymous upload failed (${response.status}).`);}
    const {token,url,digest,expiresAt}=await response.json() as Row;
    if(!/^mpxr_[A-Za-z0-9_-]{8,123}$/.test(String(token))||!webUrl(url)||digest!==report.contentSha256) throw Error('Anonymous upload returned an invalid receipt.');
    const file=claimFile(report.contentSha256);
    await mkdir(join(file,'..'),{recursive:true,mode:0o700});
    await writeFile(file,JSON.stringify({token,origin:api,digest,expiresAt}),{mode:0o600});
    await chmod(file,0o600);
    return {url:webUrl(url)!,digest:report.contentSha256,expiresAt:String(expiresAt).replace(/[^\dTZ:.+-]/g,''),file};
  }
}

/** A claim token, a shared link holding one, or the digest of an upload made on this machine. */
async function claimToken(value:string,origin:string) {
  const direct=/(?:^|\/)(mpxr_[A-Za-z0-9_-]+)\/?$/.exec(value)?.[1];
  if(direct) return {token:direct};
  if(!hash.test(value)) throw Error('Supply the report digest, the upload link or its mpxr_ token.');
  const file=claimFile(value);
  let saved:Row;
  try {saved=JSON.parse(await readFile(file,'utf8')) as Row;}
  catch {throw Error('No claim token for this report on this machine. Supply the upload link.');}
  if(saved.origin!==origin) throw Error('This report was uploaded to another MaxoPerf origin: '+redactResultText(String(saved.origin)));
  return {token:String(saved.token),file};
}

export interface EvidenceEntry {step:string; outcome:string; responseCode:string; message:string; bodySnippet:string}
const clean=(value:unknown,max:number)=>redactResultText(redactEvidenceText(String(value??''))).slice(0,max);

/** Redacted failure samples of a results directory, matched to the steps of its report. */
export async function collectEvidence(directory:string,report:ExternalReport):Promise<EvidenceEntry[]> {
  const known=new Map<string,Set<string>>();
  for(const bucket of report.buckets) if(bucket.outcome!=='passed') {
    const key='step' in bucket&&bucket.step?bucket.step:bucket.transaction;
    known.set(key,(known.get(key)??new Set()).add(bucket.outcome));
  }
  const entries=new Map<string,EvidenceEntry>();
  let bytes=64;
  function add(scenario:unknown,label:unknown,step:unknown,failed:string,code:unknown,message:unknown,body:unknown) {
    const id=step?sha([scenario,label,step]):sha([scenario,label]);
    const outcomes=known.get(id);
    if(!outcomes) return;
    const entry={step:id,outcome:outcomes.has(failed)?failed:[...outcomes][0]!,responseCode:clean(code,128),message:clean(message,1024),bodySnippet:clean(body,4096)};
    const key=JSON.stringify([id,entry.responseCode,entry.message]),size=Buffer.byteLength(JSON.stringify(entry))+1;
    if(entries.has(key)||entries.size>=200||bytes+size>1024*1024) return;
    bytes+=size;entries.set(key,entry);
  }
  const names=(await readdir(directory)).sort();
  // Bodies first: a matching error row without one adds nothing.
  for(const name of names) if(/^maxoperf-error-bodies\.[\w-]+\.json$/.test(name))
    for(const item of readEvidence(join(directory,name))) {
      const {status,body_text,body_encoding}=item.response;
      // A binary body is stored as base64 and has no readable snippet.
      add(item.scenario_id,item.sample_label,item.step_label,Number(status)>=400?'failed_error_code':'failed_assertion',
        item.response_code,item.response_message,body_encoding==='utf-8'?body_text:'');
    }
  if(names.includes('maxoperf-errors.ldjson')) for(const line of (await readFile(join(directory,'maxoperf-errors.ldjson'),'utf8')).split('\n')) {
    if(!line) continue;
    const row=JSON.parse(line) as Row;
    if(row.label==='COMBINED') continue;
    add(row.scenario_id,row.label,row.step_label,row.errorType==='assertion'?'failed_assertion':'failed_error_code',row.responseCode,row.responseMessage,'');
  }
  return [...entries.values()];
}

export interface ReportDestination {origin:string; account:string; project:string; name:string}
export const reportActions=['share','unshare','claim','evidence'] as const;
export type ReportAction=typeof reportActions[number];
export interface ReportRequest {action:ReportAction; value:string; revision?:string; expiry?:string; digest?:string; apply:boolean}

/**
 * One reviewed operation on a stored report. Without `apply` it reads local input only.
 * `value` is the report digest (share, unshare), a results directory (evidence) or a claim reference.
 */
export async function reportOperation(destination:ReportDestination,token:string,request:ReportRequest,signal?:AbortSignal):Promise<Row> {
  const {origin,project,name,account}=destination,{action,value,apply}=request;
  const revision=request.revision??noSourceRevision;
  if(!hash.test(revision)) throw Error('Use the full project revision.');
  const client=new HostedClient({apiOrigin:origin,apiKey:token,accountId:account});
  const call=async(path:string,method:string,body?:unknown)=>{
    const limit=AbortSignal.timeout(60000);
    try {
      return await client.request(`/v1/projects/${project}/miniperf/${name}${path}`,{method,signal:signal?AbortSignal.any([signal,limit]):limit,
        ...(body===undefined?{}:{body:JSON.stringify(body),headers:{'Content-Type':'application/json'}})}) as Row;
    } catch(error) {
      if(!(error instanceof HostedError)) throw Error('MaxoPerf request unconfirmed. Check the destination before retrying.');
      throw new HostedError(error.status,`MaxoPerf returned ${error.status} for ${action}. `+
        ([401,403].includes(error.status)?'Check the API key, account and permissions.':error.status===404?'Check the project, name, digest and revision; an anonymous upload may have expired.':'Check the remote state before retrying.'));
    }
  };
  if(action==='claim') {
    const claim=await claimToken(value,origin);
    if(!apply) return {action,apply};
    const receipt=await call('/claim-report','POST',{token:claim.token,...(request.revision&&{revision})});
    if(claim.file) await rm(claim.file,{force:true});
    return {action,apply,digest:receipt.digest,revision:receipt.revision,consoleUrl:webUrl(receipt.consoleUrl)};
  }
  if(action==='evidence') {
    let {report}=await localReportSource(value);
    // A long run first uploaded without a key was stored with wider time buckets.
    if(request.digest&&request.digest!==report.contentSha256) {
      const narrow=(await localReportSource(value,anonymousLimits).catch(()=>undefined))?.report;
      if(narrow?.contentSha256===request.digest) report=narrow;
    }
    const entries=await collectEvidence(value,report);
    const summary={action,apply,digest:report.contentSha256,revision,entries:entries.length,bytes:Buffer.byteLength(JSON.stringify({entries}))};
    if(apply) await call(`/reports/${report.contentSha256}/evidence?revision=${revision}`,'PUT',{entries});
    return summary;
  }
  if(!hash.test(value)) throw Error('Supply the full report digest.');
  const path=`/reports/${value}/share?revision=${revision}`,summary={action,apply,digest:value,revision};
  if(action==='unshare') {
    if(apply) await call(path,'DELETE');
    return summary;
  }
  const expiry=request.expiry??'2weeks';
  if(!shareExpiries.includes(expiry)) throw Error('Valid expiry values: '+shareExpiries.join(', '));
  if(!apply) return {...summary,expiry};
  const share=await call(path,'POST',{expiry});
  if(!webUrl(share.url)) throw Error('MaxoPerf returned an invalid link. Run unshare before retrying.');
  return {...summary,url:webUrl(share.url),expiresAt:share.expiresAt};
}
