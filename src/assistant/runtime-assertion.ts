import { createConnection } from 'node:net';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { isAbsolute } from 'node:path';

export interface RuntimeObservation {
  schemaVersion: 1; observationId: string; pngBase64: string;
  viewport: {width:number;height:number}; elements: {ref:string;role:string;clickable:boolean;bounds:[number,number,number,number];name?:string}[];
}
export interface RuntimeAssertionOptions {
  socketPath:string; handshake:string; runId:string; runnerId:string; browserId:string; stepId:string;
  invocationId:string; attemptId:string; origin:string; allowedOrigins:readonly string[];
  observation:RuntimeObservation;
  /** Trusted host must authorize the authored step and the already-redacted observation. */
  authorize:(input:{stepId:string;origin:string;observation:RuntimeObservation})=>boolean;
  signal?:AbortSignal; timeoutMs?:number;
}
export interface RuntimeAssertionReceipt {
  runId:string; runnerId:string; browserId:string; stepId:string; invocationId:string;
  outcome:'passed'|'assertion_failed'|'operational_failure'; reasonCode:string; aiMs:number; actionMs:0;
}
const ID=/^[A-Za-z0-9_-]{1,128}$/;
const roles=new Set(['button','link','img','heading','text','listitem','article','region','generic']);
const smallInt=(value:unknown,min:number,max:number):value is number => typeof value==='number' && Number.isInteger(value) && value>=min && value<=max;
const codes=new Set(['RUNTIME_AI_NOT_AUTHORIZED','RUNTIME_AI_PROVIDER_UNAVAILABLE','RUNTIME_AI_PROVIDER_REFUSED','RUNTIME_AI_TIMEOUT','RUNTIME_AI_CANCELLED','RUNTIME_AI_BUDGET_EXCEEDED','RUNTIME_AI_TARGET_CHANGED','RUNTIME_AI_TARGET_UNCERTAIN','RUNTIME_AI_EVIDENCE_UNAVAILABLE']);
const object=(value:unknown):value is Record<string,unknown> => !!value && typeof value==='object' && !Array.isArray(value);
const exact=(value:Record<string,unknown>,keys:string[]) => Object.keys(value).length===keys.length && keys.every(key=>Object.hasOwn(value,key));
function isOrigin(origin:string):boolean { try { const url=new URL(origin); return url.origin===origin && ['http:','https:'].includes(url.protocol); } catch {return false;} }

/** Assert-only protocol. Caller supplies an explicitly authorized, already-redacted browser observation. */
export async function evaluateRuntimeAssertion(options:RuntimeAssertionOptions):Promise<RuntimeAssertionReceipt> {
  const {socketPath,handshake,runId,runnerId,browserId,stepId,invocationId,attemptId,origin}=options;
  let observation:RuntimeObservation;
  try { observation=structuredClone(options.observation); } catch { throw new Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE'); }
  if (typeof socketPath!=='string' || !isAbsolute(socketPath) || typeof handshake!=='string' || !/^[a-f0-9]{64}$/.test(handshake) || ![runId,runnerId,browserId,stepId,invocationId,attemptId].every(v=>typeof v==='string' && ID.test(v)) ||
      !isOrigin(origin) || !Array.isArray(options.allowedOrigins) || !options.allowedOrigins.includes(origin) || typeof options.authorize!=='function') throw new Error('RUNTIME_AI_NOT_AUTHORIZED');
  if (!object(observation) || !exact(observation,['schemaVersion','observationId','pngBase64','viewport','elements']) || observation.schemaVersion!==1 || !ID.test(observation.observationId) || observation.observationId.length>64 || typeof observation.pngBase64!=='string' || observation.pngBase64.length>2796204 || !/^[A-Za-z0-9+/]+={0,2}$/.test(observation.pngBase64) || !object(observation.viewport) || !exact(observation.viewport,['width','height']) || !smallInt(observation.viewport.width,1,2048) || !smallInt(observation.viewport.height,1,2048) || !Array.isArray(observation.elements) || observation.elements.length>64 || !observation.elements.every(element=>object(element) && exact(element,['ref','role','clickable','bounds',...(Object.hasOwn(element,'name') ? ['name'] : [])]) && typeof element.ref==='string' && /^e-[0-9]{1,6}$/.test(element.ref) && typeof element.role==='string' && roles.has(element.role) && typeof element.clickable==='boolean' && (element.name===undefined || typeof element.name==='string' && element.name.length<=128) && Array.isArray(element.bounds) && element.bounds.length===4 && element.bounds.every((n,i)=>smallInt(n,i<2 ? 0 : 1,2048))) || Buffer.byteLength(JSON.stringify(observation))>3*1024*1024) throw new Error('RUNTIME_AI_EVIDENCE_UNAVAILABLE');
  Object.freeze(observation.viewport); for (const element of observation.elements) {Object.freeze(element.bounds);Object.freeze(element);} Object.freeze(observation.elements); Object.freeze(observation);
  let authorized=false;
  try { authorized=options.authorize({stepId,origin,observation})===true; } catch { /* Deny. */ }
  if (!authorized) throw new Error('RUNTIME_AI_NOT_AUTHORIZED');
  const timeoutMs=options.timeoutMs ?? 20000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs<1 || timeoutMs>20000) throw new Error('RUNTIME_AI_NOT_AUTHORIZED');
  if (options.signal?.aborted) throw new Error('RUNTIME_AI_CANCELLED');
  const timeout=AbortSignal.timeout(timeoutMs), signal=options.signal ? AbortSignal.any([options.signal,timeout]) : timeout;
  const socket=createConnection(socketPath); socket.on('error',()=>{}); const lines=createInterface({input:socket}); lines.on('error',()=>{});
  const abort=()=>socket.destroy(); signal.addEventListener('abort',abort,{once:true});
  const deadline=performance.now()+timeoutMs;
  const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  const send=async(frame:unknown):Promise<Record<string,unknown>>=>{
    const response=once(lines,'line',{signal}); socket.write(JSON.stringify(frame)+'\n');
    const [line]=await response;
    if (typeof line!=='string' || Buffer.byteLength(line)>4096) throw new Error('invalid reply');
    const parsed:unknown=JSON.parse(line); if (!object(parsed)) throw new Error('invalid reply'); return parsed;
  };
  try {
    await once(socket,'connect',{signal});
    const hello=await send({schemaVersion:1,handshake,stepId,browserId});
    if (hello.schemaVersion!==1 || hello.runId!==runId || hello.runnerId!==runnerId || !object(hello.node) || hello.node.id!==stepId || hello.node.mode!=='assert' || !Array.isArray(hello.node.origins) || !(hello.node.origins.includes(origin) || (hello.node.origins.length===1 && hello.node.origins[0]==='*'))) throw new Error('RUNTIME_AI_NOT_AUTHORIZED');
    const identity={runId,runnerId,browserId,stepId,invocationId}; const start=performance.now();
    const result=await send({operation:'evaluate',origin,remainingMs:remaining(),body:{...identity,decisionIndex:0,attemptId,observation}});
    const aiMs=Math.min(20000,Math.max(0,Math.round(performance.now()-start)));
    let outcome:RuntimeAssertionReceipt['outcome']='operational_failure', reasonCode='RUNTIME_AI_PROVIDER_UNAVAILABLE';
    if (exact(result,['decision']) && object(result.decision) && exact(result.decision,['schemaVersion','observationId','kind','outcome']) && result.decision.schemaVersion===1 && result.decision.observationId===observation.observationId && result.decision.kind==='assertion' && (result.decision.outcome==='pass' || result.decision.outcome==='fail')) {
      outcome=result.decision.outcome==='pass' ? 'passed':'assertion_failed'; reasonCode=outcome==='passed' ? 'assertion_passed':'RUNTIME_AI_ASSERTION_FALSE';
    } else if (exact(result,['code']) && typeof result.code==='string' && codes.has(result.code)) reasonCode=result.code;
    const receipt:RuntimeAssertionReceipt={...identity,outcome,reasonCode,aiMs,actionMs:0};
    const completed=await send({operation:'complete',origin,remainingMs:remaining(),body:receipt});
    if (!exact(completed,['accepted']) || completed.accepted!==true) throw new Error('RUNTIME_AI_PROVIDER_UNAVAILABLE');
    return receipt;
  } catch (error) {
    if (signal.aborted) throw new Error(options.signal?.aborted ? 'RUNTIME_AI_CANCELLED':'RUNTIME_AI_TIMEOUT');
    if (error instanceof Error && error.message==='RUNTIME_AI_NOT_AUTHORIZED') throw error;
    throw new Error('RUNTIME_AI_PROVIDER_UNAVAILABLE');
  } finally { signal.removeEventListener('abort',abort); lines.close(); socket.destroy(); }
}
