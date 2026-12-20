import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {closeSync,constants,fstatSync,lstatSync,openSync} from 'node:fs';
import {createConnection,type Socket} from 'node:net';
import {isAbsolute} from 'node:path';
import type {Page} from 'playwright-core';
import type {RuntimeNode,Evaluator} from './runtime-step.js';
import {z} from 'zod';
import type {ApiRuntimeProvider,ApiRuntimeReceipt} from './api-runtime.js';
import {aiJson} from './ai-json.js';
import {parseStrictJson} from './strict-json.js';
import {decision,RuntimeFailure,type RuntimeOptions} from './runtime.js';

export interface Broker {path:string;handshake:string}

export function takeBroker():Broker|undefined {
  const path=process.env.MAXOPERF_RUNTIME_AI_SOCKET;
  const handshake=process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE;
  delete process.env.MAXOPERF_RUNTIME_AI_SOCKET;
  delete process.env.MAXOPERF_RUNTIME_AI_HANDSHAKE;
  if(path===undefined&&handshake===undefined)return;
  if(!path||!isAbsolute(path)||path.includes('\0')||!handshake||!/^[a-f0-9]{64}$/.test(handshake)||process.platform!=='linux')
    throw new RuntimeFailure('NOT_AUTHORIZED');
  return {path,handshake};
}

// The supervisor removes the fence before taking its exclusive drain lock.
// flock on the inherited descriptor stays held by this process until close.
function acquire(socket:Socket,path:string){
  let fd:number|undefined;
  try {
    fd=openSync(path,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
    const file=fstatSync(fd);
    if(!file.isFile()||spawnSync('/usr/bin/flock',['--shared','--nonblock','3'],{
      stdio:['ignore','ignore','ignore',fd],timeout:500,env:{}
    }).status!==0)throw Error();
    const current=lstatSync(path);
    if(socket.destroyed||!socket.readable||current.dev!==file.dev||current.ino!==file.ino)throw Error();
    const held=fd;
    return ()=>closeSync(held);
  }catch{
    if(fd!==undefined)closeSync(fd);
    throw new RuntimeFailure('CANCELLED');
  }
}

function exchange(socket:Socket,frame:unknown,signal:AbortSignal,max=1024){
  const payload=JSON.stringify(frame)+'\n';
  if(Buffer.byteLength(payload)>3*1024*1024)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
  return new Promise<Record<string,unknown>>((resolve,reject)=>{
    const chunks:Buffer[]=[];
    let size=0;
    function cleanup(){
      socket.off('data',data);
      socket.off('close',failed);
      signal.removeEventListener('abort',cancel);
    }
    function failed(){cleanup();reject(new RuntimeFailure('PROVIDER_UNAVAILABLE'))}
    function cancel(){cleanup();socket.destroy();reject(new RuntimeFailure(signal.reason?.name==='TimeoutError'?'TIMEOUT':'CANCELLED'))}
    function data(chunk:Buffer){
      size+=chunk.length;
      const end=chunk.indexOf(10);
      if(size>max||(end!==-1&&end!==chunk.length-1))return failed();
      chunks.push(chunk);
      if(end===-1)return;
      cleanup();
      try{
        const reply=parseStrictJson(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(chunks,size)));
        if(!reply||Array.isArray(reply)||typeof reply!=='object')return failed();
        resolve(reply as Record<string,unknown>);
      }catch{failed()}
    }
    if(signal.aborted)return cancel();
    if(socket.destroyed)return failed();
    signal.addEventListener('abort',cancel,{once:true});
    socket.once('close',failed);
    socket.on('data',data);
    socket.write(payload);
  });
}

const codes=new Set(['NOT_AUTHORIZED','PROVIDER_UNAVAILABLE','PROVIDER_REFUSED','TIMEOUT','CANCELLED','BUDGET_EXCEEDED',
  'TARGET_CHANGED','TARGET_UNCERTAIN','EVIDENCE_UNAVAILABLE']);
const browsers=new WeakMap<Page,string>();
type Receipt=Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0];

async function connect(broker:Broker,runId:string,runnerId:string,node:RuntimeNode,browserId:string,
    origin:string,signal:AbortSignal,record:(receipt:Receipt)=>void){
  const deadline=performance.now()+20000;
  const lifetime=AbortSignal.timeout(20000);
  const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  const {stepId,mode}=node;
  const invocationId=randomUUID();
  const identity={runId,runnerId,browserId,stepId,invocationId};
  const socket=createConnection(broker.path);
  socket.on('error',()=>socket.destroy());
  try {
    const hello=await exchange(socket,{schemaVersion:1,handshake:broker.handshake,stepId,browserId},
      AbortSignal.any([signal,lifetime]),256*1024);
    const grant=hello.node as Record<string,unknown>|undefined;
    if(hello.schemaVersion!==2||hello.runId!==runId||hello.runnerId!==runnerId||
       grant?.id!==stepId||grant.mode!==mode||grant.op!==(mode==='act'?'click':mode)||
       !Array.isArray(grant.refs)||grant.refs.length||!Array.isArray(grant.origins)||
       grant.input!==(mode==='type'?'worker':undefined)||
       grant.variable!==(mode==='read'?'worker':undefined)||
       !grant.origins.includes(origin)||grant.origins.includes('*'))
      throw new RuntimeFailure('NOT_AUTHORIZED');
    let index=0,stored=false,unread=false;
    async function evaluate(observation:unknown,stepSignal?:AbortSignal){
      const body={...identity,decisionIndex:index,attemptId:randomUUID(),observation,values:{}};
      // Until one well-formed reply arrives, the worker may have stored this decision.
      unread=true;
      const response=await exchange(socket,{operation:'evaluate',origin,remainingMs:remaining(),body},
        AbortSignal.any([signal,stepSignal??signal,lifetime]));
      if(Object.keys(response).length!==1)throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
      unread=false;
      stored=!Object.hasOwn(response,'code');
      // Only a stored decision advances the index. A denied evaluate leaves nothing for the receipt to claim.
      if(stored)index++;
      if(Object.hasOwn(response,'code')){
        const code=typeof response.code==='string'&&response.code.startsWith('RUNTIME_AI_')
          ?response.code.slice('RUNTIME_AI_'.length):'PROVIDER_UNAVAILABLE';
        // MaxoPerf has one uncertain code. For an assertion it is the verdict that was uncertain.
        if(mode==='assert'&&code==='TARGET_UNCERTAIN')throw new RuntimeFailure('ASSERTION_UNCERTAIN');
        throw new RuntimeFailure(codes.has(code)?code:'PROVIDER_UNAVAILABLE');
      }
      return response.decision;
    }
    async function complete(receipt:Receipt){
      // Cancelling the in-flight exchange tears down its only socket. A new connection would create
      // a different invocation, never confirm this one. Keep the reason the step stopped for.
      if((socket.destroyed||lifetime.aborted)&&/^RUNTIME_AI_(CANCELLED|TIMEOUT)$/.test(receipt.reasonCode)||
          socket.destroyed&&receipt.reasonCode==='RUNTIME_AI_ACTION_UNCERTAIN')return record(receipt);
      const {outcome,aiMs,actionMs}=receipt;
      if(unread&&!index){
        // No reply was read, so capture_failed would claim no decision exists. Report the receipt as unconfirmed.
        const failure=new RuntimeFailure('RECEIPT_UNCONFIRMED');
        record({...receipt,outcome:'operational_failure',reasonCode:failure.message});
        throw failure;
      }
      let reasonCode=receipt.reasonCode==='RUNTIME_AI_ASSERTION_UNCERTAIN'?'RUNTIME_AI_TARGET_UNCERTAIN':receipt.reasonCode;
      // After a stored click, pass, fail, scroll or wait reply MaxoPerf accepts only these failures. Any other local
      // failure (a failed freshness capture, a hook) means the evidence could not be confirmed current.
      if(outcome==='operational_failure'&&stored&&!/^RUNTIME_AI_(?:PROVIDER_UNAVAILABLE|CANCELLED|TIMEOUT|TARGET_CHANGED|ACTION_UNCERTAIN|DECISION_LIMIT)$/.test(reasonCode))
        reasonCode='RUNTIME_AI_TARGET_CHANGED';
      const body={...identity,outcome,reasonCode:index?reasonCode:signal.aborted?'cancelled_before_decision':'capture_failed',
        aiMs:index?Math.min(aiMs,20000):0,actionMs:index?Math.min(actionMs,20000):0};
      try{
        const ack=await exchange(socket,{operation:'complete',origin,remainingMs:remaining(),body},lifetime);
        if(ack.accepted!==true||Object.keys(ack).length!==1)throw Error();
      }catch{
        const failure=new RuntimeFailure('RECEIPT_UNCONFIRMED');
        record({...receipt,outcome:'operational_failure',reasonCode:failure.message});
        throw failure;
      }
      record(receipt);
    }
    return {invocationId,socket,lifetime,evaluate,complete};
  }catch(error){socket.destroy();throw error;}
}

export async function brokerStep(broker:Broker,runId:string,runnerId:string,node:RuntimeNode,page:Page,
  signal:AbortSignal,record:(receipt:Receipt)=>void,execute:(provider:Evaluator,options:RuntimeOptions)=>Promise<unknown>){
  const origin=URL.parse(page.url())?.origin;
  if(!origin||!/^https?:\/\//.test(origin)||node.stepId.startsWith('mp-api-'))throw new RuntimeFailure('NOT_AUTHORIZED');
  const browserId=browsers.get(page)??randomUUID();
  browsers.set(page,browserId);
  const {socket,lifetime,invocationId,evaluate,complete}=await connect(broker,runId,runnerId,node,browserId,origin,signal,record);
  try{
    let receipt:Receipt|undefined;
    const provider:Evaluator={async decide(_instruction,evidence,stepSignal){
      const {mode:observed,...observation}=evidence as Record<string,unknown>;
      if(observed!==node.mode||URL.parse(page.url())?.origin!==origin)throw new RuntimeFailure('NOT_AUTHORIZED');
      return evaluate(observation,stepSignal);
    }};
    try{
      return await execute(provider,{invocationId,requiredOrigin:origin,onReceipt:r=>{receipt=r},
        acquire:()=>{
          if(signal.aborted||lifetime.aborted||URL.parse(page.url())?.origin!==origin)throw new RuntimeFailure('CANCELLED');
          return acquire(socket,broker.path+'.fence');
        }});
    }finally{
      if(receipt)await complete(receipt);
    }
  }finally{socket.destroy()}
}

const apiEvidence=z.strictObject({
  schemaVersion:z.literal(2),observationId:z.string().uuid(),
  mode:z.literal('assert'),redacted:z.boolean(),
  response:z.strictObject({status:z.int().min(100).max(599),body:z.string().refine(v=>Buffer.byteLength(v)<=32768)}),
});
const interrupted=(signal:AbortSignal)=>signal.reason?.name==='TimeoutError'?'TIMEOUT':'CANCELLED';

/** One response, one decision. Only the supervisor resolves the reviewed
 * instruction. The browserId protocol slot identifies this API invocation. */
export async function brokerApiStep(broker:Broker,runId:string,runnerId:string,node:RuntimeNode,origin:string,
    signal:AbortSignal,record:(receipt:Receipt)=>void,execute:(provider:ApiRuntimeProvider)=>Promise<ApiRuntimeReceipt>){
  if(node.mode!=='assert'||typeof node.stepId!=='string'||!/^mp-api-[a-f0-9]{64}$/.test(node.stepId)||!/^https?:\/\//.test(origin)||
      origin.length>2048||origin.includes('*')||URL.parse(origin)?.origin!==origin)
    throw new RuntimeFailure('NOT_AUTHORIZED');
  if(signal.aborted)throw new RuntimeFailure(interrupted(signal));
  const {socket,lifetime,invocationId,evaluate,complete}=await connect(broker,runId,runnerId,node,randomUUID(),origin,signal,record);
  try{
    let observationId:string|undefined,verdict:'pass'|'fail'|undefined,failure:string|undefined;
    const provider:ApiRuntimeProvider={async decideApi(_instruction,evidence,stepSignal){
      if(observationId||failure){
        failure='PROVIDER_UNAVAILABLE';
        throw new RuntimeFailure(failure);
      }
      try{
        const observation=apiEvidence.parse(JSON.parse(aiJson(evidence,new Set(),65536)));
        observationId=observation.observationId;
        const reply=decision.options[0].safeParse(await evaluate(observation,stepSignal));
        if(!reply.success||reply.data.outcome==='uncertain')throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
        if(reply.data.observationId!==observationId)throw new RuntimeFailure('TARGET_CHANGED');
        verdict=reply.data.outcome;
        return reply.data;
      }catch(error){
        // evaluateApiRuntime maps provider exceptions to a generic failure.
        // Preserve the supervisor's bounded reason for the matching receipt.
        failure=error instanceof RuntimeFailure?error.message.slice('RUNTIME_AI_'.length):
          observationId?'PROVIDER_UNAVAILABLE':'EVIDENCE_UNAVAILABLE';
        throw new RuntimeFailure(failure);
      }
    }};
    let result:ApiRuntimeReceipt|undefined;
    try{if(!signal.aborted)result=await execute(provider);}catch{failure??='PROVIDER_UNAVAILABLE';}
    const decisions=observationId?1:0;
    // A lost tool call outranks how the decision ended. It must not read as safe to repeat.
    if(result?.reasonCode==='RUNTIME_AI_ACTION_UNCERTAIN')failure='ACTION_UNCERTAIN';
    else if(signal.aborted)failure=interrupted(signal);
    else if(lifetime.aborted)failure='TIMEOUT';
    else if(!failure){
      if(!result||result.decisions!==decisions||(observationId&&result.observationId!==observationId))
        failure='PROVIDER_UNAVAILABLE';
      else if(result.outcome==='operational_failure'){
        const code=typeof result.reasonCode==='string'?result.reasonCode.replace(/^RUNTIME_AI_/,''):'';
        failure=codes.has(code)&&(!decisions||code==='TIMEOUT'||code==='CANCELLED')?code:'PROVIDER_UNAVAILABLE';
      }else if(!verdict||result.outcome!==(verdict==='pass'?'passed':'assertion_failed')||
          result.reasonCode!==(verdict==='pass'?'assertion_passed':'RUNTIME_AI_ASSERTION_FALSE'))
        failure='PROVIDER_UNAVAILABLE';
    }
    const receipt:Receipt={
      invocationId,decisions,actionMs:0,
      aiMs:decisions&&result&&Number.isSafeInteger(result.aiMs)?Math.max(0,Math.min(result.aiMs,20000)):0,
      outcome:failure?'operational_failure':result!.outcome,
      reasonCode:failure?'RUNTIME_AI_'+failure:result!.reasonCode,
    };
    await complete(receipt);
    if(failure)throw new RuntimeFailure(failure);
    if(receipt.outcome==='assertion_failed')throw Object.assign(new RuntimeFailure('ASSERTION_FALSE'),{name:'AssertionError'});
  }finally{socket.destroy()}
}
