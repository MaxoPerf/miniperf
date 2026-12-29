import {fetch} from '../fetch.js';
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {createExtensionWorker} from '../extension-worker.js';
import {InferenceFailure,type InferenceFailureCode,type InferenceRequest} from '@maxoperf/miniperf-sdk';
import {redactResultText} from '../ldjson.js';
import {resolvePluginPackage} from '../plugin-package.js';
import {providerEndpoint,redactProviderText,validProviderKey,type ProviderApproval} from './provider.js';

const codes:readonly InferenceFailureCode[]=['incompatible_version','invalid_request','unsupported_operation','unauthorized','refused','rate_limited',
  'unavailable','timeout','cancelled','limit_exceeded','invalid_response'];
function failure(code:unknown) {
  return new InferenceFailure(codes.includes(code as InferenceFailureCode) ? code as InferenceFailureCode : 'unavailable');
}
function clean(text:string,key?:string) {
  return redactProviderText(redactResultText(key ? text.replaceAll(key,'[REDACTED]') : text));
}

function cleanProposal(value:unknown,key?:string,depth=0):unknown {
  if (depth>32) throw failure('limit_exceeded');
  if (typeof value==='string') return clean(value,key);
  if (Array.isArray(value)) return value.map(item=>cleanProposal(item,key,depth+1));
  if (value && typeof value==='object') return Object.fromEntries(Object.entries(value).map(([field,item])=>
    [clean(field,key),/password|passwd|secret|token|authorization|cookie|api[_-]?key|signature/i.test(field)
      ? '[REDACTED]' : cleanProposal(item,key,depth+1)]));
  return value;
}

export async function previewInference(workspace:string, plugin:string, id:string, input:Omit<InferenceRequest,'version'>, key?:string, credentialEnv?:string) {
  if (!/^[a-z0-9][a-z0-9._-]{0,127}:[a-z0-9][a-z0-9._-]{0,127}$/.test(id) || !input.prompt || !input.model || input.model.length>200 ||
    Buffer.byteLength(input.prompt)+Buffer.byteLength(input.context)>65536 || !validProviderKey(key) || (key && [id,plugin,input.endpoint,input.model,credentialEnv ?? ''].some(text=>text.includes(key)))) {
    throw failure('invalid_request');
  }
  const endpoint=providerEndpoint(input).href;
  const pkg=await resolvePluginPackage(workspace,plugin); // Read package identity without importing executable code.
  const selection={package:plugin,version:pkg.version,id,...(credentialEnv && {credentialEnv})};
  const request:InferenceRequest={version:'1.0',operation:input.operation,mode:input.mode,endpoint,model:input.model,
    prompt:clean(input.prompt,key),context:clean(input.context,key)};
  if (Buffer.byteLength(request.prompt)+Buffer.byteLength(request.context)>65536) throw failure('limit_exceeded');
  const digest='sha256:'+createHash('sha256').update(JSON.stringify({selection,request})).digest('hex');
  return {selection,request,digest};
}

/** Gateways may expect the credential verbatim in their own header instead of bearer authorization. */
export function credentialHeaders(key?:string,header?:string):Record<string,string> {
  return !key ? {} : header ? {[header]:key} : {authorization:'Bearer '+key};
}

async function postJson(endpoint:string,body:string,key:string|undefined,signal:AbortSignal,header?:string):Promise<unknown> {
  const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',...credentialHeaders(key,header)},
    body,signal,redirect:'error'});
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw failure([401,403].includes(response.status)?'unauthorized':response.status===429?'rate_limited':'unavailable');
  }
  const chunks:Uint8Array[]=[];let size=0;
  for await (const chunk of response.body) {
    size+=chunk.byteLength;
    if (size>262144) throw failure('limit_exceeded');
    chunks.push(chunk);
  }
  try {return JSON.parse(Buffer.concat(chunks).toString('utf8'));} catch {throw failure('invalid_response');}
}

export async function sendInference(workspace:string,preview:Awaited<ReturnType<typeof previewInference>>,approval:ProviderApproval) {
  const digest='sha256:'+createHash('sha256').update(JSON.stringify({selection:preview.selection,request:preview.request})).digest('hex');
  if (!approval.approved || approval.previewDigest!==digest || Boolean(approval.apiKey)!==Boolean(preview.selection.credentialEnv)) throw new Error('Provider request differs from approved preview');
  let line='';
  const publish=(text:string)=>{if(text) approval.onText?.(clean(text,approval.apiKey));};
  const proposals=await runInference(workspace,preview.selection,preview.request,approval,text=>{
    // Keep a partial line so credential fields and tokens split across events stay redacted.
    line+=text;
    const end=line.lastIndexOf('\n')+1;
    if (end) {publish(line.slice(0,end));line=line.slice(end);}
  });
  publish(line);
  return proposals;
}

/** Run one installed provider. Callers own consent and the handling of raw reply text. */
export async function runInference(workspace:string,selection:{id:string;package:string;version:string},request:InferenceRequest,
  approval:{apiKey?:string;apiKeyHeader?:string;signal?:AbortSignal;timeoutMs?:number},onText:(text:string)=>void) {
  if (!validProviderKey(approval.apiKey)) throw failure('invalid_request');
  const stop=new AbortController(), deadline=AbortSignal.timeout(approval.timeoutMs ?? 30000);
  const signal=AbortSignal.any([stop.signal,deadline,...(approval.signal ? [approval.signal] : [])]);
  const interruption=()=>failure(approval.signal?.aborted ? 'cancelled' : 'timeout');
  if (signal.aborted) throw interruption();
  const worker=createExtensionWorker(new URL('./inference-worker.js',import.meta.url),{workspace,selection,request});
  let abort:(()=>void)|undefined, posted=false, pendingPost:Promise<void>|undefined;
  const proposals:{name:string;arguments:unknown}[]=[];
  let total=0,events=0;
  try {
    await new Promise<void>((resolve,reject)=>{
      abort=()=>{worker.postMessage({type:'abort'});reject(interruption());};
      signal.addEventListener('abort',abort,{once:true});
      worker.once('error',()=>reject(failure('unavailable')));
      worker.once('exit',()=>reject(failure('invalid_response')));
      worker.on('message',message=>{
        try {
          if (signal.aborted) throw interruption();
          if (++events>1026) throw failure('limit_exceeded');
          if (message.type==='post' && !posted && typeof message.body==='string' && Buffer.byteLength(message.body)<=(request.image?4<<20:65536)) {
            posted=true;
            pendingPost=postJson(request.endpoint,message.body,approval.apiKey,signal,approval.apiKeyHeader)
              .then(body=>worker.postMessage({type:'response',body}))
              .catch(error=>worker.postMessage({type:'response',error:failure(error?.code).code}));
          } else if (message.type==='text' && typeof message.text==='string') {
            total+=Buffer.byteLength(message.text);
            if (total>65536) throw failure('limit_exceeded');
            onText(message.text);
          } else if (message.type==='tool-proposal' && typeof message.name==='string' && typeof message.args==='string') {
            total+=Buffer.byteLength(message.name)+Buffer.byteLength(message.args);
            if (proposals.length>=8 || total>65536 || Buffer.byteLength(message.args)>8192) throw failure('limit_exceeded');
            const data=cleanProposal(JSON.parse(message.args),approval.apiKey);
            proposals.push({name:clean(message.name,approval.apiKey),arguments:data});
          } else if (message.type==='complete') resolve();
          else if (message.type==='failure') throw failure(message.code);
          else throw failure('invalid_response');
        } catch (error) {reject(error instanceof InferenceFailure ? error : failure('invalid_response'));}
      });
      if (signal.aborted) abort();
    });
    return proposals;
  } finally {
    if (abort) signal.removeEventListener('abort',abort);
    if (signal.aborted) await delay(50);
    stop.abort();
    await worker.terminate();
    await pendingPost;
  }
}
