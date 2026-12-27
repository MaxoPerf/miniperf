import {brokerControlNode} from './control.js';
import {randomUUID} from 'node:crypto';
import {isDeepStrictEqual} from 'node:util';
import {spawnSync} from 'node:child_process';
import {closeSync,constants,fstatSync,lstatSync,openSync} from 'node:fs';
import {createConnection,type Socket} from 'node:net';
import {isAbsolute} from 'node:path';
import type {Page} from 'playwright-core';
import {runtimeNode,runtimeOperationBinding,type RuntimeNode,type RuntimeOperationBinding,type Evaluator} from './runtime-step.js';
import {apiIntentRequest,type RequestGrant} from './api-request-intent.js';
import {z} from 'zod';
import type {ApiRuntimeProvider,ApiRuntimeReceipt} from './api-runtime.js';
import {aiJson} from './ai-json.js';
import {parseStrictJson} from './strict-json.js';
import {controlFailure,decision,RuntimeFailure,type RuntimeOptions} from './runtime.js';

export interface Broker {path:string;handshake:string;revision?:string}
/** A platform started this run. Its grant may name any site and the values of variables to send with a decision. */
export interface PlatformBroker {values:(names:readonly string[])=>Record<string,string>}
const variableName=/^[A-Za-z_][A-Za-z0-9_]*$/;
const legacyRoles=new Set(['button','link','img','heading','text','listitem','article','region','generic']);
/** The observation of grant version 1: no editable flag, the older roles, at most 64 elements. */
function legacyObservation(observation:unknown){
  const {elements,...rest}=observation as {elements:{role:string;editable?:boolean}[]};
  return {...rest,schemaVersion:1,elements:elements.slice(0,64).map(({editable:_editable,role,...element})=>
    ({...element,role:legacyRoles.has(role)?role:'generic'}))};
}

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
    origin:string,signal:AbortSignal,record:(receipt:Receipt)=>void,binding?:RuntimeOperationBinding,platform?:PlatformBroker){
  const deadline=performance.now()+20000;
  const lifetime=AbortSignal.timeout(20000);
  const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  const {stepId,mode}=node;
  const invocationId=randomUUID();
  const identity={runId,runnerId,browserId,stepId,invocationId};
  const socket=createConnection(broker.path);
  socket.on('error',()=>socket.destroy());
  try {
    const protocol=binding?{schemaVersion:4,capability:'runtimeOperationV1',...binding}:{schemaVersion:1};
    const hello=await exchange(socket,{...protocol,handshake:broker.handshake,stepId,browserId},
      AbortSignal.any([signal,lifetime]),256*1024);
    const grant=hello.node as Record<string,unknown>|undefined;
    // A platform run also takes grant version 1 (act and assert, no refs) and a grant for any site.
    const legacy=!!platform&&!binding&&hello.schemaVersion===1;
    const refs=grant?.refs;
    const exactOrigins=Array.isArray(grant?.origins)&&grant.origins.includes(origin)&&!grant.origins.includes('*');
    const grantOk=platform
      ?(legacy?refs===undefined&&grant?.op===undefined&&(mode==='act'||mode==='assert'):
          Array.isArray(refs)&&refs.every(name=>typeof name==='string'&&variableName.test(name))&&grant?.op===(binding?.operation??(mode==='act'?'click':mode)))&&
        (Array.isArray(grant?.origins)&&(exactOrigins||grant.origins.length===1&&grant.origins[0]==='*'))&&
        (mode==='type'&&!legacy?typeof grant?.input==='string'&&grant.input.trim()!=='':grant?.input===undefined)&&
        (mode==='read'&&!legacy?typeof grant?.variable==='string'&&variableName.test(grant.variable):grant?.variable===undefined)
      :grant?.op===(binding?.operation??(mode==='act'?'click':mode))&&
        Array.isArray(grant.refs)&&!grant.refs.length&&Array.isArray(grant.origins)&&
        grant.input===(mode==='type'?'worker':undefined)&&grant.variable===(mode==='read'?'worker':undefined)&&
        grant.origins.includes(origin)&&!grant.origins.includes('*');
    if(!(binding?hello.schemaVersion===4:platform?hello.schemaVersion===1||hello.schemaVersion===2:hello.schemaVersion===2)||(binding&&hello.capability!=='runtimeOperationV1')||
       hello.runId!==runId||hello.runnerId!==runnerId||
       grant?.id!==stepId||grant.mode!==mode||grant.argumentsSha256!==binding?.argumentsSha256||!grantOk)
      throw new RuntimeFailure('NOT_AUTHORIZED');
    const names=legacy?[]:(refs as string[]|undefined)??[];
    let values:Record<string,string>|undefined;
    let index=0,stored=false,unread=false;
    async function evaluate(observation:unknown,stepSignal?:AbortSignal){
      // Before anything is sent: a value that cannot be sent ends the step with no decision stored.
      if(!legacy&&values===undefined){
        try{values=platform&&names.length?platform.values(names):{};}catch{throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');}
        if(Object.values(values).some(value=>[...value].length>1024)||
          Object.values(values).reduce((sum,value)=>sum+Buffer.byteLength(value),0)>2048)throw new RuntimeFailure('EVIDENCE_UNAVAILABLE');
      }
      const body={...identity,decisionIndex:index,attemptId:randomUUID(),observation:legacy?legacyObservation(observation):observation,...(!legacy&&{values})};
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
      const reply=response.decision as Record<string,unknown>|undefined;
      return legacy&&reply?.schemaVersion===1?{...reply,schemaVersion:2}:reply;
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
  signal:AbortSignal,record:(receipt:Receipt)=>void,execute:(provider:Evaluator,options:RuntimeOptions)=>Promise<unknown>,binding?:RuntimeOperationBinding,platform?:PlatformBroker){
  const origin=URL.parse(page.url())?.origin;
  if(!origin||!/^https?:\/\//.test(origin)||(!platform&&node.stepId.startsWith('mp-api-')))throw new RuntimeFailure('NOT_AUTHORIZED');
  const browserId=browsers.get(page)??randomUUID();
  browsers.set(page,browserId);
  const {socket,lifetime,invocationId,evaluate,complete}=await connect(broker,runId,runnerId,node,browserId,origin,signal,record,binding,platform);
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

/** Authorize exactly one reviewed native request and require its terminal acknowledgement. */
export async function brokerRequestStep(broker:Broker,runId:string,runnerId:string,node:RuntimeNode,grant:RequestGrant,
    visit:{scenario:string;user:number;iteration:number},signal:AbortSignal,record:(receipt:Receipt)=>void,
    execute:(provider:ApiRuntimeProvider)=>Promise<ApiRuntimeReceipt>):Promise<ApiRuntimeReceipt>{
  const invalid=()=>new RuntimeFailure('NOT_AUTHORIZED');
  let request:RequestGrant['request'];
  try{request=apiIntentRequest(grant.instruction.split('\n').at(-1)!);}catch{throw invalid();}
  const binding=runtimeOperationBinding('request',request)!;
  if(!isDeepStrictEqual(request,grant.request)||!isDeepStrictEqual(node,runtimeNode(visit.scenario,grant.path,'request','http','request',request))||
    !visit.scenario||![visit.user,visit.iteration].every(n=>Number.isSafeInteger(n)&&n>0))throw invalid();
  if(signal.aborted)throw new RuntimeFailure(interrupted(signal));
  const origin=new URL(request.url).origin,browserId=randomUUID(),invocationId=randomUUID();
  const identity={runId,runnerId,browserId,stepId:node.stepId,invocationId};
  const socket=createConnection(broker.path),lifetime=AbortSignal.timeout(20000),deadline=performance.now()+20000;
  socket.on('error',()=>socket.destroy());
  const active=AbortSignal.any([signal,lifetime]);
  const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  try{
    const hello=await exchange(socket,{schemaVersion:5,capability:'httpRequestV1',operation:'request',
      argumentsSha256:binding.argumentsSha256,stepId:node.stepId,browserId,...visit,handshake:broker.handshake},active,256*1024);
    const expected={schemaVersion:5,capability:'httpRequestV1',runId,runnerId,...visit,browserId,
      node:{id:node.stepId,mode:'request',op:'request',argumentsSha256:binding.argumentsSha256,origins:[origin],refs:[]}};
    if(!isDeepStrictEqual(hello,expected))throw invalid();
    let observationId:string|undefined,valid=false,failed=false;
    const provider:ApiRuntimeProvider={async decideApi(){throw invalid();},async decideRequest(_instruction,evidence,stepSignal){
      if(observationId||failed){failed=true;throw invalid();}
      if(!z.string().uuid().safeParse(evidence.observationId).success||!isDeepStrictEqual(evidence,
        {schemaVersion:2,observationId:evidence.observationId,mode:'request',request})) {failed=true;throw invalid();}
      observationId=evidence.observationId;
      const response=await exchange(socket,{operation:'evaluate',origin,remainingMs:remaining(),body:{...identity,
        decisionIndex:0,attemptId:randomUUID(),observation:evidence,values:{}}},AbortSignal.any([active,stepSignal??active]));
      const expectedDecision={schemaVersion:2,observationId,kind:'request',...request};
      if(!isDeepStrictEqual(response,{decision:expectedDecision})){failed=true;throw invalid();}
      valid=true;return expectedDecision;
    }};
    let result:ApiRuntimeReceipt|undefined;
    try{result=await execute(provider);}catch{failed=true;}
    if(signal.aborted||lifetime.aborted||failed||!valid||!result||result.decisions!==1||result.observationId!==observationId||
      result.outcome!=='passed'||result.reasonCode!=='request_authorized')throw new RuntimeFailure('PROVIDER_UNAVAILABLE');
    const receipt:Receipt={invocationId,decisions:1,actionMs:0,aiMs:Number.isSafeInteger(result.aiMs)?Math.max(0,Math.min(result.aiMs,20000)):0,
      outcome:'passed',reasonCode:'request_authorized'};
    try{
      const ack=await exchange(socket,{operation:'complete',origin,remainingMs:remaining(),body:{...identity,
        outcome:receipt.outcome,reasonCode:receipt.reasonCode,aiMs:receipt.aiMs,actionMs:0}},active);
      if(!isDeepStrictEqual(ack,{accepted:true}))throw Error();
    }catch{record({...receipt,outcome:'operational_failure',reasonCode:'RUNTIME_AI_RECEIPT_UNCONFIRMED'});throw new RuntimeFailure('RECEIPT_UNCONFIRMED');}
    record(receipt);return result;
  }finally{socket.destroy();}
}

async function controlGrant(socket:Socket,broker:Broker,runId:string,runnerId:string,revision:string,scenario:string|undefined,
    node:import('./control.js').PlannedControl,signal:AbortSignal){
  const hello=await exchange(socket,{schemaVersion:3,handshake:broker.handshake,capability:'aiControlV1',
    runId,runnerId,revision,...(scenario&&{scenario}),nodeId:node.id},
    AbortSignal.any([signal,AbortSignal.timeout(20000)]),256*1024);
  const grant=z.strictObject({modes:z.array(z.enum(['act','assert','decide'])).min(1),
    origins:z.array(z.string().refine(value=>/^https?:\/\//.test(value)&&URL.parse(value)?.origin===value)).min(1),
    maxDecisions:z.int().min(1).max(30),shareEvidence:z.literal(true)}).safeParse(hello.grant);
  const keys=['schemaVersion','capability','runId','runnerId','revision','node','grant'];
  if(Object.keys(hello).length!==keys.length||keys.some(k=>!Object.hasOwn(hello,k))||hello.schemaVersion!==3||
    hello.capability!=='aiControlV1'||hello.runId!==runId||hello.runnerId!==runnerId||hello.revision!==revision||
    !isDeepStrictEqual(hello.node,brokerControlNode(node))||!grant.success||!grant.data.modes.includes('decide'))
    throw new RuntimeFailure('NOT_AUTHORIZED');
  return grant.data;
}

// Negotiate every reviewed node, including dormant arms, before any application traffic.
// A capability probe opens no visit and never reserves an observation or charge.
export async function checkControlGrant(broker:Broker,runId:string,runnerId:string,scenario:string,
    node:import('./control.js').PlannedControl,demand:number,signal:AbortSignal,requiredOrigin?:string){
  if(!broker.revision||!/^[a-f0-9]{64}$/.test(broker.revision)||!Number.isSafeInteger(demand)||demand<1)
    throw new RuntimeFailure('NOT_AUTHORIZED');
  const socket=createConnection(broker.path);
  socket.on('error',()=>socket.destroy());
  try{
    const grant=await controlGrant(socket,broker,runId,runnerId,broker.revision,scenario,node,signal);
    if(grant.maxDecisions<demand||requiredOrigin&&!grant.origins.includes(requiredOrigin)||node.refresh&&!grant.origins.includes(new URL(node.refresh.url).origin))
      throw new RuntimeFailure('NOT_AUTHORIZED');
  }finally{socket.destroy();}
}

/** Versioned control exchange. A visit must be opened before any authored effect. */
export async function openControlVisit(broker:Broker,runId:string,runnerId:string,revision:string,
    node:import('./control.js').PlannedControl,occurrence:import('./control.js').ControlOccurrence,
    origin:string|undefined,signal:AbortSignal,scenario?:string){
  const {createHash}=await import('node:crypto');
  node=structuredClone(brokerControlNode(node));occurrence=structuredClone(occurrence);
  const invalid=()=>new RuntimeFailure('NOT_AUTHORIZED');
  if(!/^[a-f0-9]{64}$/.test(revision)||occurrence.nodeId!==node.id||occurrence.path!==node.path||
    !Number.isSafeInteger(occurrence.user)||occurrence.user<0||!Number.isSafeInteger(occurrence.iteration)||occurrence.iteration<0||
    !Array.isArray(occurrence.loop)||occurrence.loop.some(n=>!Number.isSafeInteger(n)||n<0)||
    origin!==undefined&&(URL.parse(origin)?.origin!==origin||!/^https?:\/\//.test(origin)))throw invalid();
  const visitId=createHash('sha256').update(JSON.stringify([runId,runnerId,revision,scenario,node.id,node.path,
    occurrence.user,occurrence.iteration,occurrence.loop])).digest('hex');
  let socket:Socket|undefined;
  let closed=false,lastConfirmed:string|null=null,attempt=0;
  let pending:{observationId:string;value:boolean|string}|undefined;
  let inFlight=false;
  const attempted=new Set<string>();
  type Grant=Awaited<ReturnType<typeof controlGrant>>;
  let approved:Grant|undefined;
  // A reply that no request produced, such as the result of a plugin step, has no origin of its own: the visit then sits on the first origin that the grant names.
  let sentOrigin=origin;
  let lifetime:AbortSignal;
  function disconnect(){socket?.destroy();socket=undefined;}
  // A visit can outlive a worker connection. Authenticate each operation,
  // keeping just the observation and its acknowledgement on the same socket.
  async function connectOperation(active:AbortSignal){
    disconnect();
    const peer=socket=createConnection(broker.path);
    peer.on('error',()=>peer.destroy());
    lifetime=AbortSignal.timeout(20000);
    try{
      const grant=await controlGrant(peer,broker,runId,runnerId,revision,scenario,node,AbortSignal.any([active,lifetime]));
      if(socket!==peer||origin!==undefined&&!grant.origins.includes(origin)||(approved&&!isDeepStrictEqual(approved,grant)))throw invalid();
      approved=grant;sentOrigin=origin??grant.origins[0];
    }catch(error){peer.destroy();throw error;}
  }
  function send(frame:unknown,active:AbortSignal){
    if(!socket)throw invalid();
    return exchange(socket,frame,AbortSignal.any([active,lifetime]));
  }
  const ack=(reply:Record<string,unknown>,observationId:string|null,fresh=false)=>{
    const expected={schemaVersion:3,kind:'acknowledgement',visitId,observationId,accepted:true,...(fresh?{fresh:true}:{})};
    if(JSON.stringify(Object.keys(reply).sort())!==JSON.stringify(Object.keys(expected).sort())||
       Object.entries(expected).some(([k,v])=>reply[k]!==v))throw new RuntimeFailure('RECEIPT_UNCONFIRMED');
  };
  try{
    await connectOperation(signal);
    const start={schemaVersion:3,kind:'visit-start',visitId,nodeId:node.id,path:node.path,
      user:occurrence.user,iteration:occurrence.iteration,loop:occurrence.loop};
    ack(await send(start,signal),null,true);
    disconnect();
    return {
      visitId,
      async decideControl(_instruction:string,evidence:unknown,stepSignal?:AbortSignal){
        if(closed||pending||inFlight||_instruction!==node.question||!evidence||typeof evidence!=='object'||Array.isArray(evidence))throw invalid();
        const observation=evidence as Record<string,unknown>;
        if(observation.schemaVersion!==2||observation.mode!=='decide'||
          JSON.stringify(observation.labels??null)!==JSON.stringify(node.labels??null))throw invalid();
        const observationId=observation.observationId;
        if(typeof observationId!=='string'||!z.string().uuid().safeParse(observationId).success||attempted.has(observationId))throw invalid();
        attempted.add(observationId);inFlight=true;
        const current=stepSignal?AbortSignal.any([signal,stepSignal]):signal;
        await connectOperation(current);
        const reply=await send({schemaVersion:3,kind:'observation',visitId,observationId,attempt:++attempt,evidence:observation,origin:sentOrigin},current);
        if(Object.keys(reply).length===1&&Object.hasOwn(reply,'code'))
          throw controlFailure(reply.code)??new RuntimeFailure('DECISION_INVALID');
        const valid=z.strictObject({schemaVersion:z.literal(3),kind:z.literal('decision'),observationId:z.literal(observationId),
          value:z.union([z.boolean(),z.string()])}).safeParse(reply);
        if(!valid.success||(node.labels?!node.labels.includes(String(valid.data.value))||typeof valid.data.value!=='string':typeof valid.data.value!=='boolean'))
          throw new RuntimeFailure('DECISION_INVALID');
        pending={observationId,value:valid.data.value};inFlight=false;
        return valid.data;
      },
      async confirm(observationId:string,value:boolean|string,stepSignal?:AbortSignal){
        if(closed||inFlight||!pending||pending.observationId!==observationId||pending.value!==value)throw invalid();
        const current=stepSignal?AbortSignal.any([signal,stepSignal]):signal;
        inFlight=true;
        try{ack(await send({schemaVersion:3,kind:'complete',visitId,observationId,value},current),observationId);}
        catch{throw new RuntimeFailure('RECEIPT_UNCONFIRMED');}
        finally{disconnect();}
        inFlight=false;pending=undefined;lastConfirmed=observationId;
      },
      async finish(outcome:string,bodyCount:number,skippedSlots:string[],settlement?:AbortSignal,staleObservationId?:string,
          failure?:'exhausted'|'timedOut'){
        if(failure&&(outcome!=='operational_failure'||staleObservationId||failure==='exhausted'&&!node.maxAttempts))throw invalid();
        const latest=pending?.observationId??lastConfirmed;
        if(staleObservationId!==undefined&&(outcome!=='operational_failure'||node.evidence!=='page'||staleObservationId!==latest))
          throw invalid();
        if(closed||(pending&&outcome==='passed')||!Number.isSafeInteger(bodyCount)||bodyCount<0||!Array.isArray(skippedSlots)||
          skippedSlots.some(slot=>!node.children.includes(slot))||new Set(skippedSlots).size!==skippedSlots.length||
          !['passed','operational_failure','cancelled'].includes(outcome))throw invalid();
        closed=true;
        // Cancellation may settle a failed visit, never authorize a new effect.
        const current=outcome==='passed'?signal:settlement??signal;
        try{
          await connectOperation(current);
          ack(await send({schemaVersion:3,kind:'terminal',visitId,observationId:staleObservationId||failure==='timedOut'||outcome==='cancelled'?lastConfirmed:latest,
            ...(pending&&outcome==='operational_failure'&&!failure&&!staleObservationId&&{unconfirmed:true}),
            ...(staleObservationId&&{staleObservationId}),...(failure&&{[failure]:true}),outcome,bodyCount,skippedSlots},current),null);
        }catch{throw new RuntimeFailure('RECEIPT_UNCONFIRMED');}
        finally{disconnect();}
      },
      close(){closed=true;disconnect();},
    };
  }catch(error){disconnect();throw error;}
}
