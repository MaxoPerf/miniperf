import {randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {closeSync,constants,fstatSync,lstatSync,openSync} from 'node:fs';
import {createConnection,type Socket} from 'node:net';
import {isAbsolute} from 'node:path';
import type {Page} from 'playwright-core';
import type {RuntimeNode,Evaluator} from './runtime-step.js';
import {RuntimeFailure,type RuntimeOptions} from './runtime.js';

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
        const reply=JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
        if(!reply||Array.isArray(reply)||typeof reply!=='object')return failed();
        resolve(reply);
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

const codes=new Set(['NOT_AUTHORIZED','PROVIDER_UNAVAILABLE','TIMEOUT','CANCELLED','BUDGET_EXCEEDED',
  'TARGET_CHANGED','TARGET_UNCERTAIN','EVIDENCE_UNAVAILABLE']);
const browsers=new WeakMap<Page,string>();
type Receipt=Parameters<NonNullable<RuntimeOptions['onReceipt']>>[0];

export async function brokerStep(broker:Broker,runId:string,runnerId:string,node:RuntimeNode,page:Page,
  signal:AbortSignal,record:(receipt:Receipt)=>void,execute:(provider:Evaluator,options:RuntimeOptions)=>Promise<unknown>){
  const deadline=performance.now()+20000;
  const lifetime=AbortSignal.timeout(20000);
  const remaining=()=>Math.max(1,Math.floor(deadline-performance.now()));
  const origin=URL.parse(page.url())?.origin;
  if(!origin||!/^https?:\/\//.test(origin))throw new RuntimeFailure('NOT_AUTHORIZED');
  const browserId=browsers.get(page)??randomUUID();
  browsers.set(page,browserId);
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
    let index=0,receipt:Receipt|undefined;
    const provider:Evaluator={async decide(_instruction,evidence,stepSignal){
      const {mode:observed,...observation}=evidence as Record<string,unknown>;
      if(observed!==mode||URL.parse(page.url())?.origin!==origin)throw new RuntimeFailure('NOT_AUTHORIZED');
      const body={...identity,decisionIndex:index++,attemptId:randomUUID(),observation,values:{}};
      const response=await exchange(socket,{operation:'evaluate',origin,remainingMs:remaining(),body},
        AbortSignal.any([stepSignal??signal,lifetime]));
      if(typeof response.code==='string'&&response.code.startsWith('RUNTIME_AI_')){
        const code=response.code.slice('RUNTIME_AI_'.length);
        throw new RuntimeFailure(codes.has(code)?code:'PROVIDER_UNAVAILABLE');
      }
      return response.decision;
    }};
    try{
      return await execute(provider,{invocationId,requiredOrigin:origin,onReceipt:r=>{receipt=r},
        acquire:()=>{
          if(signal.aborted||lifetime.aborted||URL.parse(page.url())?.origin!==origin)throw new RuntimeFailure('CANCELLED');
          return acquire(socket,broker.path+'.fence');
        }});
    }finally{
      if(receipt){
        const {outcome,reasonCode,aiMs,actionMs}=receipt;
        const body={...identity,outcome,reasonCode:index?reasonCode:signal.aborted?'cancelled_before_decision':'capture_failed',
          aiMs:index?Math.min(aiMs,20000):0,actionMs:index?Math.min(actionMs,20000):0};
        try{
          const ack=await exchange(socket,{operation:'complete',origin,remainingMs:remaining(),body},lifetime);
          if(ack.accepted!==true)throw Error();
        }catch{
          const failure=new RuntimeFailure('RECEIPT_UNCONFIRMED');
          record({...receipt,outcome:'operational_failure',reasonCode:failure.message});
          throw failure;
        }
        record(receipt);
      }
    }
  }finally{socket.destroy()}
}
