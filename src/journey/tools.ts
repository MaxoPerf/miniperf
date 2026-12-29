import {fetch} from '../fetch.js';
import {randomUUID} from 'node:crypto';
import {realpathSync} from 'node:fs';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {ErrorCode,ListResourcesResultSchema,ListToolsResultSchema,McpError,type Tool as McpTool} from '@modelcontextprotocol/sdk/types.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport,StreamableHTTPError} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {z} from 'zod';
import {callExternal,expandHeaders,httpRefused,toolFile,type ToolDelivery} from './tool-external.js';
import {packageEntry} from './tool-pins.js';

import {origin,tunnelToken} from './tunnels.js';
import {toolSchema,serverSchema} from './declarations.js';
export {toolSchema,serverSchema};
type Fields = Record<string, unknown>;
class VersionMismatch extends Error {
  constructor(){super('MCP server version mismatch. Review the server release before changing expectedVersion.');}
}
type Tool = z.infer<typeof toolSchema>;
/** Stable failure classes. Peer text is never attached: it can echo credentials. */
export type ToolFailure='tool_error'|'protocol_error'|'disconnected'|'timeout'|'invalid_output'|'failed';
/** One direct or hook call. Arguments and results are never recorded. */
export type ToolReceipt={callId:string;tool:string;outcome:'completed'|'failed'|'interrupted';
  durationMs:number;code?:string;hook?:unknown};
function toolFailure(message:string,tool:string,code:ToolFailure,extra?:Fields){
  // Every timeout keeps the standard name, which run outcomes classify as timed out.
  return Object.assign(Error(message),{tool,code,...extra},code==='timeout'&&{name:'TimeoutError'});
}
function mcpFailure(error:unknown,name:string){
  const rpc=error instanceof McpError?error.code:undefined;
  // The server answered with something MiniPerf cannot read: that is not a lost connection.
  const unreadable=error instanceof z.core.$ZodError||error instanceof SyntaxError||
    error instanceof StreamableHTTPError&&error.code===-1;
  const code:ToolFailure=error instanceof McpFailure?error.kind:unreadable?'invalid_output':rpc===undefined||rpc===ErrorCode.ConnectionClosed?'disconnected':
    rpc===ErrorCode.RequestTimeout?'timeout':'protocol_error';
  return toolFailure('MCP tool '+name+' failed ('+code+'). Verify the server and call outcome before retrying.',
    name,code,code==='protocol_error'?{rpcCode:rpc}:undefined);
}
class McpFailure extends Error {
  constructor(readonly kind:ToolFailure){super();}
}

export function aiPhases(tool:Tool,method:string):('compile'|'runtime')[] {
  if(own(own(tool.functions,method),'ai')!==true) return [];
  return tool.inject?['runtime']:['compile','runtime'];
}

function own(value:unknown, key:string):unknown {
  if(!value || (typeof value!=='object' && typeof value!=='function')) return;
  return Object.getOwnPropertyDescriptor(value,key)?.value;
}

function moduleUrl(tool:Tool, root:string) {
  if(tool.package) {
    const file = packageEntry(root,tool.package);
    if(!isAbsolute(file)) throw Error('Expected an installed tool package');
    return pathToFileURL(file).href;
  }
  const file = toolFile(root,tool.module!);
  if(/\.[cm]?ts$/.test(file) && !process.features.typescript)
    throw Error('TypeScript tool modules need Node.js 22.18 or later. Upgrade Node.js or point the tool at compiled JavaScript.');
  return pathToFileURL(file).href;
}

async function localTool<T>(name:string,work:()=>T|Promise<T>):Promise<T> {
  try { return await work(); }
  catch(error) {
    const failure=toolFailure('Tool '+name+' failed. Verify the call outcome before retrying.',name,'failed');
    if(error instanceof Error && error.name==='AssertionError') failure.name='AssertionError';
    throw failure;
  }
}

async function interruptible<T>(signal:AbortSignal, work:()=>Promise<T>):Promise<T> {
  signal.throwIfAborted();
  let stop!:()=>void;
  const cancel = new Promise<never>((_,reject)=>{
    stop=()=>reject(signal.reason);
    signal.addEventListener('abort',stop,{once:true});
  });
  try { return await Promise.race([work(),cancel]); }
  finally { signal.removeEventListener('abort',stop); }
}

import {aiJson,collectCredentialValue,collectCredentials as collectRaw} from './ai-json.js';
export {aiJson};
/** Masks the values that `${env.NAME}` in a tool header expands to, as well as the text as written. */
export function collectCredentials(secrets:Set<string>,...sources:unknown[]) {
  collectRaw(secrets,...sources);
  for(const source of sources)if(source&&typeof source==='object'&&!Array.isArray(source))
    for(const [name,value] of Object.entries(source as Record<string,unknown>)) {
      if(typeof value!=='string'||!value.includes('${env.'))continue;
      collectCredentialValue(secrets,expandHeaders({[name]:value},true)![name]!);
      for(const [,variable] of value.matchAll(/\$\{env\.(\w+)\}/g))collectCredentialValue(secrets,process.env[variable!]??'');
    }
}

/** Per-user registry. Only construct after the caller has granted project tool execution. */
export function createTools(project:Fields, root:string, signal:AbortSignal, tunnels:Readonly<Record<string,string>>={},
  onReceipt?:(receipt:ToolReceipt)=>void|Promise<void>,currentSignal?:()=>AbortSignal) {
  const workspace=realpathSync(root);
  const clients=new Map<string,Promise<Client>>();
  const sessions=new Map<Client,StdioClientTransport|StreamableHTTPClientTransport>();
  const pages=new WeakMap<object,Map<string,object>>();
  const lifetime=new AbortController();
  const active=AbortSignal.any([signal,lifetime.signal]);
  const tasks=new Set<Promise<unknown>>();
  let closing:Promise<void>|undefined;
  const ready=new WeakSet<Client>();
  let incomplete=false;

  async function release(client:Client,transport:StdioClientTransport|StreamableHTTPClientTransport) {
    try {
      if(transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
        await interruptible(AbortSignal.timeout(5000),()=>transport.terminateSession());
      }
    } finally {
      await client.close();
    }
  }

  // Ends a session no later call can use, so dead clients do not accumulate.
  // A failed DELETE after a failed handshake is still reported by close().
  function drop(client:Client) {
    const transport=sessions.get(client);
    if(!transport)return;
    sessions.delete(client);
    const task:Promise<unknown>=release(client,transport)
      .catch(()=>{if(!ready.has(client))incomplete=true;})
      .finally(()=>tasks.delete(task));
    tasks.add(task);
  }

  // A peer that restarted or expired the session rejects its identifier. Forget
  // it so the next call reconnects. The failed call itself is never sent again.
  async function expire(alias:string,pending:Promise<Client>,error:unknown) {
    if(!(error instanceof StreamableHTTPError)||error.code!==404&&error.code!==400)return;
    if(clients.get(alias)!==pending)return;
    clients.delete(alias);
    drop(await pending);
  }

  function operationSignal(deadline:AbortSignal) {
    return AbortSignal.any(currentSignal?[active,currentSignal(),deadline]:[active,deadline]);
  }
  function connect(alias:string, timeout:number,signal:AbortSignal) {
    signal.throwIfAborted();
    const prior=clients.get(alias);
    if(prior) return prior;
    const parsed=serverSchema.safeParse(own(own(project.mcp,'servers'),alias));
    if(!parsed.success) throw Error('Invalid or missing MCP server '+alias);
    const {expectedVersion,...spec}=parsed.data;
    if('tunnel' in spec&&!Object.hasOwn(tunnels,spec.tunnel))throw Error('Missing tunnel '+spec.tunnel);
    const token='tunnel' in spec?tunnelToken(tunnels,spec.tunnel):undefined;
    const transport='command' in spec ?
      new StdioClientTransport({...spec,cwd:workspace,stderr:'ignore'}) :
      new StreamableHTTPClientTransport(new URL('tunnel' in spec?
        origin(tunnels[spec.tunnel],spec.tunnel)+spec.path:spec.url),{
        requestInit:{headers:'headers' in spec?spec.headers:
          token?{Authorization:'Bearer '+token}:undefined,redirect:'error'},
        // The SDK closes its transport on a failed handshake. The peer may
        // already have allocated a session, so DELETE needs its own deadline.
        fetch:(url,init)=>fetch(url,{...init,redirect:'error',
          signal:init?.method==='DELETE'?AbortSignal.timeout(5000):init?.signal})
      });
    const client=new Client({name:'miniperf',version:'1'});
    sessions.set(client,transport);
    const discard=()=>{if(clients.get(alias)===connected)clients.delete(alias);drop(client);};
    const connected:Promise<Client>=client.connect(transport,{signal,timeout}).then(()=>{
      if(expectedVersion!==undefined&&client.getServerVersion()?.version!==expectedVersion)
        throw new VersionMismatch();
      ready.add(client);
      return client;
    }).catch(error=>{
      // A mismatched release stays refused. Any other failure may be transient.
      if(!(error instanceof VersionMismatch))discard();
      throw error;
    });
    clients.set(alias,connected);
    client.onclose=discard;
    return connected;
  }

  // Only for explicitly requested discovery. Do not cache or compile a server's
  // output schemas while inspecting its advertised capabilities.
  async function discover(alias:string,timeout:number,resources:ReadonlyMap<string,string>=new Map()) {
    const signal=operationSignal(AbortSignal.timeout(timeout));
    let pending:Promise<Client>|undefined;
    try {
      const client=await interruptible(signal,()=>pending=connect(alias,timeout,signal));
      const methods:McpTool[]=[];
      const seen=new Set<string>();
      let cursor:string|undefined;
      const capabilities=client.getServerCapabilities();
      if(capabilities?.tools) do {
        signal.throwIfAborted();
        const page=await client.request({method:'tools/list',params:cursor===undefined?{}:{cursor}},
          ListToolsResultSchema,{signal,timeout});
        if(methods.length+page.tools.length>512) throw Error();
        methods.push(...page.tools);
        cursor=page.nextCursor;
        if(cursor!==undefined){
          if(seen.has(cursor)||seen.size>=15) throw Error();
          seen.add(cursor);
        }
      } while(cursor!==undefined);
      // Match reviewed URIs locally. Never expose a peer's raw resource inventory.
      const advertised=new Set<string>();
      seen.clear();
      let count=0;
      if(resources.size&&capabilities?.resources) do {
        signal.throwIfAborted();
        const page=await client.request({method:'resources/list',params:cursor===undefined?{}:{cursor}},
          ListResourcesResultSchema,{signal,timeout});
        count+=page.resources.length;
        if(count>512)throw Error();
        for(const entry of page.resources)advertised.add(entry.uri);
        cursor=page.nextCursor;
        if(cursor!==undefined){
          if(seen.has(cursor)||seen.size>=15)throw Error();
          seen.add(cursor);
        }
      } while(cursor!==undefined);
      return {version:client.getServerVersion()?.version,methods,
        resources:[...resources].filter(([,uri])=>advertised.has(uri)).map(([name])=>name).sort()};
    } catch(error) {
      if(error instanceof VersionMismatch)throw error;
      if(pending)await expire(alias,pending,error);
      throw Error('MCP discovery failed. Check connectivity, server limits and credentials.');
    }
  }

  async function invoke(namespace:string,method:string,tool:Tool,args:Fields,ctx:Fields,aborted:AbortSignal,ai:boolean,delivery:ToolDelivery) {
    const name=namespace+'.'+method;
    const selection=own(tool.functions,method) as {parameters?:string[];resource?:string}|undefined;
    if(tool.functions && !selection) throw Error('Undeclared tool '+name);
    if(tool.python) return callExternal({python:tool.python,interpreter:tool.interpreter},workspace,name,method,args,aborted,delivery);
    if(tool.command) return callExternal({command:tool.command,args:tool.args},workspace,name,method,args,aborted,delivery);
    const callId=typeof ctx.callId==='string'?ctx.callId:undefined;
    if(tool.http) return callExternal({http:tool.http,headers:{...tool.headers,...(callId&&{'idempotency-key':callId})}},
      workspace,name,method,args,aborted,delivery);
    if(tool.mcp) {
      let pending:Promise<Client>|undefined;
      try {
        if(selection?.resource&&Reflect.ownKeys(args).length)throw new McpFailure('failed');
        const client=await (pending=connect(tool.mcp,tool.timeoutMs??60000,aborted));
        aborted.throwIfAborted();
        if(ai||!selection?.resource)delivery.state='dispatched';
        if(selection?.resource){
          const uri=selection.resource;
          const {contents}=await client.readResource({uri},{signal:aborted,timeout:tool.timeoutMs});
          aborted.throwIfAborted();
          const item=contents[0];
          if(contents.length!==1||item.uri!==uri||'blob' in item||typeof item.text!=='string'||
             Buffer.byteLength(item.text)>65536)throw new McpFailure('invalid_output');
          return item.text;
        }
        const result=await client.callTool({name:method,arguments:args,...(callId&&{_meta:{'miniperf/callId':callId}})},
          undefined,{signal:aborted,timeout:tool.timeoutMs});
        if(result.isError) {
          delivery.state='refused';
          throw new McpFailure('tool_error');
        }
        if(result.structuredContent) return result.structuredContent;
        const content=result.content;
        if(!Array.isArray(content)) throw new McpFailure('invalid_output');
        if(ai) {
          if(content.some(block=>block.type!=='text')) throw new McpFailure('invalid_output');
          return content.map(block=>block.text).join('\n');
        }
        if(content.length===1 && content[0].type==='text') return content[0].text;
        return content;
      } catch(error) {
        aborted.throwIfAborted();
        if(error instanceof VersionMismatch)throw error;
        if(pending)await expire(tool.mcp,pending,error);
        // Other RPC errors can originate inside a tool or during result validation.
        if(error instanceof StreamableHTTPError&&httpRefused(error.code)||
           error instanceof McpError&&error.code===ErrorCode.MethodNotFound)delivery.state='refused';
        throw mcpFailure(error,name);
      }
    }
    const url=moduleUrl(tool,workspace);
    const mod=await localTool(name,()=>import(url));
    aborted.throwIfAborted();
    if(tool.class) {
      const page=ctx.page??(typeof ctx.getPage==='function' ? await ctx.getPage() : undefined);
      aborted.throwIfAborted();
      if(!page || typeof page!=='object') throw Error('Tool '+name+' requires a live page');
      const ctor=own(mod,tool.class);
      if(typeof ctor!=='function') throw Error('Missing page class for '+name);
      let instances=pages.get(page);
      if(!instances) pages.set(page,instances=new Map());
      if(!instances.has(namespace)) {
        const created=await localTool(name,()=>Reflect.construct(ctor,[page]));
        aborted.throwIfAborted();
        instances.set(namespace,created);
      }
      const instance=instances.get(namespace)!;
      const fn=own(instance,method)??own(ctor.prototype,method);
      if(typeof fn!=='function') throw Error('Unknown page method '+name);
      const params=selection?.parameters;
      if(params && (Object.keys(args).length!==params.length || params.some(key=>!Object.hasOwn(args,key)))) {
        throw Error('Arguments do not match '+name);
      }
      delivery.state='dispatched';
      return localTool(name,()=>Reflect.apply(fn,instance,params?params.map(k=>args[k]):[args]));
    }
    const fn=own(mod,method)??own(mod.default,method);
    if(typeof fn!=='function') throw Error('Unknown function '+name);
    delivery.state='dispatched';
    return localTool(name,()=>fn(args,{...ctx,signal:aborted}));
  }

  function lookup(name:string) {
    const [namespace, ...parts]=name.split('.');
    const method=parts.join('.');
    if(!namespace || !method || ['constructor','__proto__','prototype'].includes(method)) throw Error('Invalid tool name');
    const config=own(project.tools,namespace);
    const parsed=toolSchema.safeParse(typeof config==='string'?{module:config}:config);
    if(!parsed.success) throw Error('Invalid or missing tool '+namespace);
    return {namespace,method,tool:parsed.data};
  }

  async function execute<T>({namespace,method,tool}:ReturnType<typeof lookup>,args:Fields,context:Fields,
    accept:(output:unknown)=>T,ai=false) {
    active.throwIfAborted();
    const deadline=AbortSignal.timeout(tool.timeoutMs??60000);
    const aborted=operationSignal(deadline);
    aborted.throwIfAborted();
    const delivery:ToolDelivery={state:'pending'};
    let received=false;
    const work=async()=>{
      const output=await invoke(namespace,method,tool,args,context,aborted,ai,delivery);
      received=true;
      return accept(output);
    };
    try {
      // External tools own cancellation and wait for the real process to be reaped.
      if(tool.python||tool.command||tool.http) {
        const task=work();
        tasks.add(task);
        try { return await task; }
        finally { tasks.delete(task); }
      }
      return await interruptible(aborted,work);
    } catch(error) {
      const dispatched=delivery.state==='dispatched';
      if(ai){
        if(error instanceof VersionMismatch)throw error;
        // Until the AI boundary accepts the result, only an explicit refusal resolves
        // a dispatched call. A lost, unreadable or filtered reply may follow a write.
        if(!dispatched)throw Error('AI tool failed. Verify the call outcome before retrying.');
        const message=received?(error instanceof RangeError?'Oversized AI tool data':'Unsafe AI tool data')
          :'AI tool failed. Outcome uncertain. Check effects before retrying.';
        throw new DOMException(message,'UncertainError');
      }
      if(!aborted.aborted||error instanceof Error&&error.name==='AssertionError')throw error;
      // From dispatch on, a stopped call may already have applied.
      if(error===deadline.reason||dispatched&&deadline.aborted){
        const name=namespace+'.'+method;
        throw toolFailure('Tool '+name+' timed out. Verify the call outcome before retrying.',name,'timeout',
          dispatched?{uncertain:true}:undefined);
      }
      if(dispatched)throw new DOMException('Tool call aborted. Outcome uncertain, check effects before retrying.','UncertainError');
      throw error;
    }
  }

  async function call(name:string,args:Fields,context:Fields) {
    active.throwIfAborted();
    const grant=lookup(name);
    // One identifier per invocation. A tool can use it to discard duplicates.
    const callId=randomUUID(),started=performance.now();
    let outcome:ToolReceipt['outcome']='completed',code:string|undefined;
    try {return await execute(grant,args,{...context,callId},output=>output);}
    catch(error) {
      outcome=active.aborted||currentSignal?.().aborted?'interrupted':'failed';
      const value=own(error,'code');
      if(typeof value==='string')code=value;
      throw error;
    } finally {
      await onReceipt?.({callId,tool:name,outcome,durationMs:Math.round(performance.now()-started),
        ...(code&&{code}),...(context.hook!==undefined&&{hook:context.hook})});
    }
  }

  /** One grant per step. Only the exact requested, opted-in methods can run. */
  function aiAccess(names:string[],context:Fields,sensitive:string[]=[]) {
    active.throwIfAborted();
    const denied=()=>Error('AI tool access denied. Request an exact namespace.method with ai: true.');
    const phase=context.phase??'runtime';
    if(phase!=='runtime'&&phase!=='compile') throw denied();
    const grants=new Map<string,ReturnType<typeof lookup>>();
    const secrets=new Set(sensitive.filter(Boolean));
    if(!Array.isArray(names)||names.length>64) throw denied();
    for(const name of names) {
      if(typeof name!=='string'||name.length>128||!/^[\w-]+(?:\.[\w-]+)+$/.test(name)) throw denied();
      let grant;
      try { grant=lookup(name); } catch { throw denied(); }
      const {tool,method}=grant;
      const phases=aiPhases(tool,method);
      if(!phases.length) throw denied();
      if(!phases.includes(phase)) throw Error('Use runtime AI for a tool that requires a live page.');
      const server=tool.mcp?own(own(project.mcp,'servers'),tool.mcp):undefined;
      collectCredentials(secrets,tool.headers,own(server,'headers'),own(server,'env'));
      // Tunnel credentials travel separately from the project headers and environment.
      const alias=own(server,'tunnel');
      const token=typeof alias==='string'&&tunnelToken(tunnels,alias);
      if(token)secrets.add(token);
      grants.set(name,grant);
    }
    for(const name of grants.keys()) {
      for(const secret of secrets) if(secret&&name.includes(secret)) throw denied();
    }
    // Cache even failed attempts. A timeout or unsafe result may follow a real effect.
    const attempts=new Map<string,Promise<string>>();
    async function request(name:string,args:Fields):Promise<unknown> {
      active.throwIfAborted();
      const grant=grants.get(name);
      if(!grant||!args||typeof args!=='object'||types.isProxy(args)||Array.isArray(args)) throw denied();
      const input=aiJson(args,secrets,8192);
      const params=grant.tool.functions![grant.method].parameters;
      if(params&&(params.length!==Object.keys(args).length||new Set(params).size!==params.length||
          params.some(key=>!Object.hasOwn(args,key)))) throw denied();
      const key=name+':'+input;
      let attempt=attempts.get(key);
      if(!attempt) {
        if(attempts.size>=32) throw Error('AI tool call limit reached');
        attempt=execute(grant,JSON.parse(input),context,output=>aiJson(output,secrets,16384),true);
        attempts.set(key,attempt);
      }
      const output=await attempt;
      active.throwIfAborted();
      return JSON.parse(output);
    }
    // What the model needs to build arguments: project descriptions and argument
    // names, or the input names an MCP server advertises. Peer prose stays out.
    let described:Promise<Fields[]>|undefined;
    async function signatures() {
      const servers=new Map<string,Promise<McpTool[]>>();
      return Promise.all(Array.from(grants,async ([name,{method,tool}])=>{
        const spec=tool.functions![method];
        const detail:Fields={name};
        const description=spec.description??tool.description;
        if(description)detail.description=description;
        if(spec.resource)detail.parameters=[];
        else if(spec.parameters)detail.parameters=spec.parameters;
        else if(tool.mcp) {
          let methods=servers.get(tool.mcp);
          if(!methods)servers.set(tool.mcp,methods=discover(tool.mcp,Math.min(tool.timeoutMs??10000,10000))
            .then(found=>found.methods,()=>[]));
          const schema=(await methods).find(entry=>entry.name===method)?.inputSchema;
          if(schema)detail.inputs=Object.entries(schema.properties??{}).map(([key,value])=>({name:key,
            type:typeof own(value,'type')==='string'?own(value,'type'):'unknown',required:schema.required?.includes(key)??false}));
        }
        // An unsafe or oversized declaration leaves only the granted name.
        try {return JSON.parse(aiJson(detail,secrets,4096)) as Fields;}
        catch {return {name};}
      }));
    }
    return {names:[...grants.keys()],call:request,describe:()=>described??=signatures()};
  }

  function close() {
    if(!closing) {
      lifetime.abort();
      const open=[...sessions];
      sessions.clear();
      const released=Promise.allSettled(open.map(([client,transport])=>release(client,transport)));
      closing=Promise.all([released,Promise.allSettled(tasks)]).then(([results])=>{
        if(incomplete||results.some(result=>result.status==='rejected')) throw Error('MCP session cleanup was incomplete');
      });
    }
    return closing;
  }
  return {call,aiAccess,discover,close};
}
