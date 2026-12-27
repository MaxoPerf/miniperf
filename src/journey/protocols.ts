// Native WebSocket and gRPC steps. Status, assertions and extraction share the HTTP step rules.
// Errors never carry server text or header values, which can echo credentials.
import {readFileSync} from 'node:fs';
import {AssertionError} from 'node:assert';
import * as grpc from '@grpc/grpc-js';
import protobuf from 'protobufjs';
import {Agent,buildConnector,Headers,WebSocket} from 'undici';
import {z} from 'zod';
import {isDefaultPart} from './builtin-parts.js';
import {localFile,protoFiles} from './dependencies.js';
import {bounded} from './part-limits.js';
import {builtinResponseParts,cookieHeader,extracts,inspect,pluginExtracts,protocolEvidence,responseChecks,value,requestDeadline,type HttpRuntimeEvidence} from './http.js';
import {pluginError,until,type RequestParts,type RunInspector} from './http-transport.js';
import type {EngineContext,PluginRef,RequestHook,RequestHookFactory,StepType,Transport,TransportFactory} from '@maxoperf/miniperf-sdk';
import type {EngineParts} from './engine-parts.js';
import {composeHeaders,type HeaderLayer} from './header-rules.js';
import {resolvedDuration} from './variables.js';

export type ProtocolKind='websocket'|'grpc';
type Context={
  /** The default checks and extractors, as the engine took them from the registry. */ builtin?:{response:typeof builtinResponseParts};
  root:string; headers:Record<string,string|null>; layers?:HeaderLayer[]; headerOverrides?:unknown; signal:AbortSignal;
  cookies:Map<string,string>; timing?:{latencyMs?:number}; maxResponseBytes?:number;
  onSensitive?:(value:unknown,explicit:boolean)=>void;
  /** Asked for by a run that may answer a question on the reply. Not called when the reply cannot be protected. */
  onEvidence?:(data:HttpRuntimeEvidence)=>void;
  /** Extractor and check plugins of this step. */
  parts?:{inspect?:RunInspector};
};

const headerFields=z.record(z.string(),value.nullable());
const common={
  url:z.string().min(1), headers:headerFields.optional(), timeout:z.union([z.number(),z.string()]).optional(),
  ...responseChecks, extract:pluginExtracts.optional(), 'extract-jsonpath':extracts.optional(),
};
const count=z.number().int().min(0).max(10000);
const schemas={
  websocket:z.strictObject({...common,
    protocols:z.array(z.string()).optional(), send:z.json().optional(), receive:count.optional(),
    // The expected close code. Setting it waits for the server to close.
    status:z.number().int().min(1000,'WebSocket status is a close code from 1000 to 4999').max(4999).optional(),
  }),
  grpc:z.strictObject({...common,
    proto:z.union([z.string(),z.array(z.string()).min(1)]), method:z.string().regex(/^[\w.]+\/\w+$/,'Expected package.Service/Method'),
    message:z.record(z.string(),z.json()).default({}), receive:count.min(1).optional(),
    status:z.union([z.number().int().min(0).max(16),z.enum(Object.keys(grpc.status).filter(k=>isNaN(Number(k))) as [string,...string[]])]).optional(),
  }),
};
type Spec<K extends ProtocolKind>=z.infer<(typeof schemas)[K]>;
type Common=Spec<'websocket'>|Spec<'grpc'>;

function parse<K extends ProtocolKind>(kind:K,input:Record<string,unknown>):Spec<K> {
  const result=schemas[kind].safeParse(input);
  if(!result.success){
    const issue=result.error.issues[0];
    throw Error('Invalid '+kind+' step at '+issue.path.join('.')+': '+issue.message);
  }
  const selectors=Object.values({...result.data['extract-jsonpath'],...result.data.extract});
  if(selectors.some(s=>!('jsonpath' in s)&&!('plugin' in s)&&!(kind==='grpc'&&'header' in s)))
    throw Error(kind+' extraction supports JSONPath'+(kind==='grpc'?' or header':'')+' selectors');
  if(Object.keys(result.data.extract??{}).some(key=>Object.hasOwn(result.data['extract-jsonpath']??{},key)))
    throw Error('Duplicate '+kind+' extraction name');
  return result.data as Spec<K>;
}

function timeLimit(spec:Common) {
  const timeout=resolvedDuration(spec.timeout??'30s','step timeout');
  if(timeout<1||timeout>2147483647)throw Error('Invalid step timeout');
  return Math.ceil(timeout);
}

function endpoint(input:string,schemes:[string,string]) {
  const url=URL.parse(input);
  if(!url||!schemes.includes(url.protocol.slice(0,-1))||url.username||url.password||url.hash)
    throw Error('Expected a '+schemes.join(':// or ')+':// URL without embedded credentials');
  return url;
}

function mergedHeaders(spec:Common,ctx:Context,target:URL) {
  const overrides=headerFields.safeParse(ctx.headerOverrides??{});
  if(!overrides.success)throw Error('Expected header overrides from hook');
  if(ctx.layers){
    // headerRules name HTTP(S) origins, so ws and grpc destinations match by their secure or plain HTTP equivalent.
    const http=new URL(target.href.replace(/^(?:wss|grpcs):/,'https:').replace(/^(?:ws|grpc):/,'http:'));
    const composed=composeHeaders([...ctx.layers,{headers:spec.headers??{}},{headers:overrides.data}],http,true);
    return new Map([...composed].map(([key,{value:v}])=>[key,v===null?null:String(v)] as [string,string|null]));
  }
  // A null value stays in the map so a removal also blocks automatic cookies.
  const result=new Map<string,string|null>();
  for(const scope of [ctx.headers,spec.headers??{},overrides.data])for(const [key,v] of Object.entries(scope)){
    result.set(key.toLowerCase(),v===null?null:String(v));
  }
  return result;
}

const uncertain=()=>new DOMException('Delivery uncertain. Check effects before retrying.','UncertainError');
const timedOut=()=>new DOMException('Step timed out','TimeoutError');
const failure=(message:string,responseCode:number)=>Object.assign(Error(message),{responseCode:String(responseCode)});

function finish(spec:Common,status:number,headers:Headers,body:string,kind:ProtocolKind,expected:number|undefined,
  ctx:Context,url:string,sent:ReadonlyMap<string,string|null>,shortfall?:string) {
  try {
    if(shortfall)throw new AssertionError({message:shortfall});
    const extracted=inspect({...spec,status:expected},status,headers,body,url,false,
      {protocol:kind==='grpc'?'gRPC':'WebSocket',mark:ctx.onSensitive,plugin:ctx.parts?.inspect,builtin:ctx.builtin?.response});
    // A reply that cannot be protected gives no evidence, and the step goes on as it would without a question.
    if(ctx.onEvidence)try{ctx.onEvidence(protocolEvidence(kind,url,kind==='websocket'?(spec as Spec<'websocket'>).send:(spec as Spec<'grpc'>).message,sent,{status,body,headers}));}catch{/* No evidence. */}
    return {status,body,headers:Object.fromEntries(headers),extracted};
  } catch(error) {
    if(error instanceof Error)Object.assign(error,{responseCode:String(status)});
    throw error;
  }
}

async function websocket(input:Record<string,unknown>,ctx:Context) {
  const spec=parse('websocket',input);
  const url=endpoint(spec.url,['ws','wss']);
  const outgoing=spec.send===undefined?[]:(Array.isArray(spec.send)?spec.send:[spec.send])
    .map(item=>typeof item==='string'?item:JSON.stringify(item));
  const wanted=spec.receive??(outgoing.length&&spec.status===undefined?1:0);
  const headers=mergedHeaders(spec,ctx,url);
  if(!headers.has('cookie')){
    const cookies=cookieHeader(ctx.cookies,new URL(url.href.replace(/^ws/,'http')));
    if(cookies)headers.set('cookie',cookies);
  }
  const limit=ctx.maxResponseBytes??4*1024*1024;
  using deadline=requestDeadline(ctx.signal,timeLimit(spec));
  const {signal}=deadline;
  signal.throwIfAborted();
  const messages:unknown[]=[];
  let opened=false,sent=false,closing=false,size=0;
  const started=performance.now();
  let dispatched=started;
  let socket:WebSocket;
  // A peer that never answers the close frame would otherwise keep the connection open.
  const connect=buildConnector({});
  let raw:Parameters<Parameters<typeof connect>[1]>[1]=null;
  const dispatcher=new Agent({connect:(options,callback)=>connect(options,(...result)=>{raw=result[1];callback(...result);})});
  try {
    socket=new WebSocket(url,{dispatcher,protocols:spec.protocols,
      headers:Object.fromEntries([...headers].filter((row):row is [string,string]=>row[1]!==null))});
  }
  catch { throw Error('Invalid WebSocket URL, subprotocol or header'); }
  socket.binaryType='arraybuffer';
  let abort=()=>{};
  const code=await new Promise<number>((resolve,reject)=>{
    function stop(error:unknown){
      closing=true;
      // Reject first: closing a socket that is still connecting emits close at once.
      reject(error);
      socket.close();
    }
    function done(){
      if(spec.status!==undefined||messages.length<wanted||closing)return;
      closing=true;
      socket.close(1000);
    }
    abort=()=>{
      // All replies arrived and only the close handshake is missing.
      if(!ctx.signal.aborted&&closing&&wanted&&messages.length>=wanted)resolve(1000);
      else stop(sent?uncertain():ctx.signal.aborted?ctx.signal.reason:timedOut());
    };
    signal.addEventListener('abort',abort,{once:true});
    socket.addEventListener('open',()=>{
      opened=true;
      dispatched=performance.now();
      for(const message of outgoing){socket.send(message);sent=true;}
      done();
    });
    socket.addEventListener('message',event=>{
      if(closing)return;
      if(ctx.timing&&!messages.length)ctx.timing.latencyMs=Math.round(performance.now()-dispatched);
      if(typeof event.data!=='string')return stop(Error('WebSocket binary messages are not supported'));
      size+=Buffer.byteLength(event.data);
      if(size>limit||messages.length>=10000)return stop(Error('WebSocket response exceeded the configured limit'));
      try{messages.push(JSON.parse(event.data));}catch{messages.push(event.data);}
      done();
    });
    // A close event follows every error.
    socket.addEventListener('error',()=>{});
    socket.addEventListener('close',event=>resolve(event.code));
  }).finally(()=>{
    signal.removeEventListener('abort',abort);
    raw?.end();
    setTimeout(()=>{raw?.destroy();void dispatcher.destroy();},100).unref();
  });
  if(!opened)throw Object.assign(Error('WebSocket connection or upgrade failed'),{code:'WEBSOCKET_CONNECT_FAILED'});
  const missing=messages.length<wanted;
  const normal=code===1000||code===1005;
  if(code===1006&&sent&&(missing||!wanted))throw uncertain();
  if(spec.status===undefined&&(missing||!normal))
    throw failure('WebSocket closed with code '+code+(missing?' before '+wanted+' messages':''),code);
  return finish(spec,code,new Headers(),JSON.stringify(messages),'websocket',spec.status,ctx,spec.url,headers,
    missing?'WebSocket received '+messages.length+' of '+wanted+' messages':undefined);
}

const protoCache=new Map<string,protobuf.Root>();
// Only listed project files and bundled google/protobuf types load, so reviews,
// locks and bundles see every input.
function loadProto(root:string,files:string[]) {
  const sources=files.map(file=>readFileSync(localFile(root,file),'utf8'));
  const key=JSON.stringify([files,sources]);
  let loaded=protoCache.get(key);
  if(loaded)return loaded;
  loaded=new protobuf.Root();
  const common=new Set<string>();
  for(const source of sources){
    const parsed=protobuf.parse(source,loaded,{keepCase:true});
    for(const name of [...parsed.imports??[],...parsed.weakImports??[]]){
      if(files.includes(name)||common.has(name))continue;
      const types=name.startsWith('google/protobuf/')?protobuf.common.get(name):null;
      if(!types?.nested)throw Error('List every imported .proto file in grpc proto: '+name);
      common.add(name);
      loaded.addJSON(types.nested);
    }
  }
  loaded.resolveAll();
  if(protoCache.size>=64)protoCache.clear();
  protoCache.set(key,loaded);
  return loaded;
}

// protobufjs drops unknown fields and turns mistyped values into defaults.
function checkMessage(type:protobuf.Type,input:unknown,path:string) {
  const bad=(at:string)=>{throw Error('gRPC message does not match the proto at '+at);};
  if(type.fullName.startsWith('.google.protobuf.')&&(typeof input!=='object'||input===null))bad(path);
  if(!input||typeof input!=='object'||Array.isArray(input))bad(path);
  for(const [name,item] of Object.entries(input as object)){
    const field=Object.hasOwn(type.fields,name)?type.fields[name]:bad(path+'.'+name);
    const at=path+'.'+name;
    function one(v:unknown){
      const resolved=field.resolvedType;
      if(resolved instanceof protobuf.Type)return checkMessage(resolved,v,at);
      const ok=resolved instanceof protobuf.Enum
        ?(typeof v==='string'?Object.hasOwn(resolved.values,v):Object.values(resolved.values).includes(v as number))
        :field.type==='string'?typeof v==='string'
        :field.type==='bool'?typeof v==='boolean'
        :field.type==='bytes'?typeof v==='string'&&/^[A-Za-z0-9+/]*={0,2}$/.test(v)
        :field.type==='double'||field.type==='float'?typeof v==='number'
        // 64-bit values above the safe integer range must be decimal strings.
        :/64$/.test(field.type)?Number.isSafeInteger(v)||typeof v==='string'&&/^-?\d+$/.test(v)
        :Number.isInteger(v);
      if(!ok)bad(at);
    }
    if(field.map){
      if(!item||typeof item!=='object'||Array.isArray(item))bad(at);
      Object.values(item as object).forEach(one);
    }else if(field.repeated){
      if(!Array.isArray(item))bad(at);
      (item as unknown[]).forEach(one);
    }else one(item);
  }
}

async function connected(client:grpc.Client,deadline:number,signal:AbortSignal) {
  const channel=client.getChannel();
  for(;;){
    signal.throwIfAborted();
    const state=channel.getConnectivityState(true);
    if(state===grpc.connectivityState.READY)return;
    if(state===grpc.connectivityState.TRANSIENT_FAILURE)throw failure('gRPC connection failed',grpc.status.UNAVAILABLE);
    if(Date.now()>=deadline)throw timedOut();
    await new Promise<void>(resolve=>channel.watchConnectivityState(state,Math.min(deadline,Date.now()+100),()=>resolve()));
  }
}

async function grpcCall(input:Record<string,unknown>,ctx:Context) {
  const spec=parse('grpc',input);
  const url=endpoint(spec.url,['grpc','grpcs']);
  if(!url.port||url.pathname.replace('/','')||url.search)throw Error('Expected grpc://host:port without a path');
  const root=loadProto(ctx.root,protoFiles({grpc:input})!);
  const [serviceName,methodName]=spec.method.split('/');
  const service=root.lookupService(serviceName);
  const method=Object.hasOwn(service.methods,methodName)?service.methods[methodName]:undefined;
  if(!method)throw Error('Unknown gRPC method '+spec.method);
  if(method.requestStream)throw Error('gRPC client and bidirectional streaming are not supported');
  if(spec.receive!==undefined&&!method.responseStream)throw Error('grpc receive requires a server streaming method');
  const request=method.resolvedRequestType!,reply=method.resolvedResponseType!;
  checkMessage(request,spec.message,'message');
  const payload=Buffer.from(request.encode(request.fromObject(spec.message)).finish());
  const metadata=new grpc.Metadata();
  const sentHeaders=mergedHeaders(spec,ctx,url);
  for(const [key,v] of sentHeaders){
    // HTTP defaults shared with request steps must not replace the gRPC framing.
    if(v===null||['content-type','content-length','connection','host','transfer-encoding','te','user-agent','accept'].includes(key))continue;
    try{metadata.set(key,key.endsWith('-bin')?Buffer.from(v,'base64'):v);}
    catch{throw Error('Invalid gRPC metadata name or value');}
  }
  const expected=typeof spec.status==='string'?grpc.status[spec.status as keyof typeof grpc.status]:spec.status;
  const limit=ctx.maxResponseBytes??4*1024*1024;
  const deadline=Date.now()+timeLimit(spec);
  const client=new grpc.Client(url.host,url.protocol==='grpcs:'?grpc.credentials.createSsl():grpc.credentials.createInsecure(),{
    // One dispatch per step: no proxy from the environment, retries or DNS service config.
    'grpc.enable_http_proxy':0,'grpc.enable_retries':0,'grpc.service_config_disable_resolution':1,
    'grpc.use_local_subchannel_pool':1,'grpc.max_receive_message_length':limit,
  });
  try {
    await connected(client,deadline,ctx.signal);
    const messages:unknown[]=[];
    const headers=new Headers();
    let size=0,enough=false,overflow=false;
    function remember(data:grpc.Metadata){
      for(const [key,v] of Object.entries(data.getMap()))headers.set(key,typeof v==='string'?v:v.toString('base64'));
    }
    const dispatched=performance.now();
    let latency:number|undefined;
    const answered=()=>{latency??=Math.round(performance.now()-dispatched);};
    const path='/'+service.fullName.slice(1)+'/'+methodName;
    // Unary and server streaming share one wire format.
    const call=client.makeServerStreamRequest(path,(data:Buffer)=>data,(data:Buffer)=>data,payload,metadata,{deadline});
    const abort=()=>call.cancel();
    ctx.signal.addEventListener('abort',abort,{once:true});
    const code=await new Promise<grpc.status>((resolve,reject)=>{
      call.on('metadata',data=>{answered();remember(data);});
      call.on('data',(data:Buffer)=>{
        answered();
        if(enough||overflow)return;
        size+=data.length;
        if(size>limit||messages.length>=10000){overflow=true;call.cancel();return;}
        try{messages.push(reply.toObject(reply.decode(data),{longs:String,enums:String,bytes:String,defaults:true}));}
        catch{reject(Error('gRPC response does not match the proto'));call.cancel();return;}
        if(messages.length===spec.receive){enough=true;call.cancel();}
      });
      call.on('error',()=>{}); // The status event carries the outcome.
      call.on('status',status=>{answered();remember(status.metadata);resolve(status.code);});
    }).finally(()=>ctx.signal.removeEventListener('abort',abort));
    if(ctx.timing)ctx.timing.latencyMs=latency;
    if(overflow)throw Error('gRPC response exceeded the configured limit');
    const status=enough?grpc.status.OK:code;
    const safe=['NO_SIDE_EFFECTS','IDEMPOTENT'].includes(String(method.options?.idempotency_level));
    if(ctx.signal.aborted&&!enough)throw safe?ctx.signal.reason:uncertain();
    if(status!==(expected??grpc.status.OK)){
      // The request left the client and no definitive answer came back.
      if([grpc.status.CANCELLED,grpc.status.UNKNOWN,grpc.status.DEADLINE_EXCEEDED,grpc.status.INTERNAL,grpc.status.UNAVAILABLE].includes(status)){
        if(!safe)throw uncertain();
        if(status===grpc.status.DEADLINE_EXCEEDED)throw timedOut();
      }
      if(expected===undefined)throw failure('gRPC status '+grpc.status[status],status);
    }
    if(status===grpc.status.OK&&!method.responseStream&&messages.length!==1)
      throw failure('gRPC unary call returned '+messages.length+' messages',status);
    return finish(spec,status,headers,method.responseStream?JSON.stringify(messages):JSON.stringify(messages[0]??null),'grpc',expected,ctx,spec.url,sentHeaders);
  } finally {client.close();}
}

export async function protocolRequest(kind:ProtocolKind,input:Record<string,unknown>,ctx:Context,step?:Record<string,unknown>) {
  ctx.signal.throwIfAborted();
  const response=await (kind==='grpc'?grpcCall:websocket)(input,ctx);
  if(step)step.response={status:response.status};
  return response;
}

// The lifecycle of request parts and plugin steps. The engine calls these.

type Closable={close?():unknown};
// All at the same time, so one stuck part costs one limit.
async function closeAll(made:[string,Closable,()=>string][],ms:number,mask:(text:string)=>string) {
  const results=await Promise.allSettled(made.map(([name,part])=>bounded(()=>part.close?.(),ms,undefined,name+' close()')));
  const failed=results.flatMap((result,i)=>result.status==='rejected'
    ?[mask(made[i][0]+' close() failed'+made[i][2]()+': '+(result.reason as Error)?.message)]:[]);
  if(failed.length)throw Error(failed.join('; '));
}

/** The transport and request hooks of one execution row. Users of the row share them. */
export async function createRequestParts(parts:EngineParts,scenario:{transport?:unknown;requestHooks?:unknown},
  context:EngineContext,ms:number,where:(path:string)=>string=path=>path):Promise<Pick<RequestParts,'transport'|'hooks'>&{close():Promise<void>}> {
  const made:[string,Closable,()=>string][]=[];
  let closing:Promise<void>|undefined;
  const close=()=>closing??=closeAll(made,ms,parts.mask);
  async function create<T extends Transport|RequestHook>(kind:'transports'|'requestHooks',ref:PluginRef,key:string,valid:(part:any)=>boolean) {
    const path='scenarios.'+context.scenario+'.'+key;
    const at=()=>' at '+path+' ('+where(path)+')';
    const factory=parts.get(kind,ref,path) as TransportFactory|RequestHookFactory;
    const options=parts.options(kind,ref,path);
    const creating=(async()=>{
      try {
        const part=await factory.create(options,context) as T;
        if(!part||typeof part!=='object'||!valid(part))throw Error('it returned no usable '+(kind==='transports'?'transport':'request hook'));
        return part;
      } catch(error) {
        throw Error(parts.mask(ref.plugin+' create failed'+at()+': '+(error as Error)?.message));
      }
    })();
    try {
      const part=await bounded(()=>creating,ms,context.signal,ref.plugin+' create()');
      made.push([ref.plugin,part,at]);
      return {part,at};
    } catch(error) {
      if((error as Error).name==='PluginTimeoutError')(error as Error).message+=at();
      // One that is ready after the wait ended is closed, not forgotten.
      creating.then(late=>late.close?.()).catch(()=>{});
      throw error;
    }
  }
  try {
    // The default transport is the one the engine already has.
    const ref=isDefaultPart('transports',scenario.transport)?undefined:scenario.transport as PluginRef|undefined;
    let transport:RequestParts['transport'];
    if(ref){
      const {part,at}=await create<Transport>('transports',ref,'transport',part=>typeof part.send==='function');
      transport={name:ref.plugin,transport:part,at};
    }
    const hooks:NonNullable<RequestParts['hooks']>[number][]=[];
    for(const [i,row] of ((scenario.requestHooks??[]) as PluginRef[]).entries()){
      const {part,at}=await create<RequestHook>('requestHooks',row,'requestHooks['+i+']',()=>true);
      hooks.push({name:row.plugin,hook:part,at});
    }
    return {...(transport&&{transport}),...(hooks.length&&{hooks}),close};
  } catch(error) {
    await close().catch(()=>{});
    throw error;
  }
}

export type PluginStepCall={
  scenario:string; path:string; user:number; iteration:number; label:string; signal:AbortSignal;
  resolve(value:unknown):unknown;
  vars:{contains(value:unknown):boolean; mark(value:unknown):void; redact(text:string):string};
};

/** Runs the plugin steps of one run, and closes each step type it used. */
export function pluginSteps(parts:EngineParts,context:Pick<EngineContext,'runId'|'partition'>,ms:number,
  where?:(path:string)=>string) {
  // Each step type, with the place that first used it.
  const used=new Map<string,[string,StepType,()=>string]>();
  const place=(path:string)=>' at '+path+(where?' ('+where(path)+')':'');
  // Options without templates are resolved and checked once per step.
  const fixed=new WeakMap<object,Record<string,unknown>>();
  let closing:Promise<void>|undefined;
  return {
    /** `step` is the authored step. The result is what `save` keeps. */
    async run(step:Record<string,unknown>,call:PluginStepCall):Promise<unknown> {
      const ref={plugin:step.plugin as string,...(step.with!==undefined&&{with:step.with as Record<string,unknown>})};
      const type=parts.get('steps',ref,call.path) as StepType;
      let options=fixed.get(step);
      if(!options) {
        options=parts.options('steps',ref,call.path,call.resolve);
        if(!JSON.stringify(ref.with??{}).includes('${'))fixed.set(step,options);
      }
      // A transformed secret no longer contains the original text.
      const derived=call.vars.contains(options);
      const limit=Math.ceil(resolvedDuration(call.resolve(step.timeout)??'30s','step timeout'));
      if(limit<1||limit>2147483647)throw Error('Invalid step timeout');
      call.signal.throwIfAborted();
      if(!used.has(ref.plugin)){const {path}=call;used.set(ref.plugin,[ref.plugin,type,()=>place(path)]);}
      using deadline=requestDeadline(call.signal,limit);
      const {signal}=deadline;
      try {
        const {scenario,user,iteration,label}=call;
        const result=await until(()=>type.run(options,{...context,signal,scenario,user,iteration,label}),signal);
        if(derived)call.vars.mark(result);
        return result;
      } catch(error) {
        // A step that was cut off may already have applied its effect.
        if(call.signal.aborted)throw uncertain();
        if(signal.aborted)throw Object.assign(
          new DOMException(ref.plugin+' run() did not finish within '+limit+' ms'+place(call.path),'TimeoutError'),{uncertain:true});
        throw pluginError(error,ref.plugin,'run',place(call.path),text=>parts.mask(call.vars.redact(text)));
      }
    },
    close:()=>closing??=closeAll([...used.values()],ms,parts.mask),
  };
}
