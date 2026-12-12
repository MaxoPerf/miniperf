import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {types} from 'node:util';
import {ListToolsResultSchema,type Tool as McpTool} from '@modelcontextprotocol/sdk/types.js';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {z} from 'zod';
import {callExternal,toolFile} from './tool-external.js';

type Fields = Record<string, unknown>;
const strings = z.record(z.string(),z.string());
const expectedVersion=z.string().regex(/^\d+(?:\.\d+){0,3}$/).max(40).optional();
class VersionMismatch extends Error {
  constructor(){super('MCP server version mismatch. Review the server release before changing expectedVersion.');}
}
export const serverSchema = z.union([
  z.strictObject({expectedVersion,command:z.string().min(1), args:z.array(z.string()).optional(), env:strings.optional()}),
  z.strictObject({expectedVersion,url:z.url({protocol:/^https?$/}), headers:strings.optional()})
]);
export const toolSchema = z.strictObject({
  module:z.string().min(1).optional(),
  package:z.string().regex(/^(?:@[\w.-]+\/)?[\w-][\w.-]*$/).optional(),
  mcp:z.string().min(1).optional(),
  command:z.string().trim().min(1).optional(),
  args:z.array(z.string()).optional(),
  python:z.string().min(1).optional(),
  interpreter:z.string().trim().min(1).optional(),
  http:z.url({protocol:/^https?$/}).optional(),
  headers:strings.optional(),
  class:z.string().min(1).optional(),
  inject:z.tuple([z.literal('page')]).optional(),
  description:z.string().optional(),
  timeoutMs:z.number().int().positive().max(2147483647).optional(),
  functions:z.record(z.string(),z.strictObject({
    parameters:z.array(z.string()).optional(),
    description:z.string().optional(),
    ai:z.boolean().optional()
  })).optional()
}).refine(t=>[t.module,t.package,t.mcp,t.command,t.python,t.http].filter(Boolean).length===1 &&
  (!t.headers||!!t.http) && (!t.args||!!t.command) && (!t.interpreter||!!t.python) &&
  Boolean(t.class)===Boolean(t.inject) && (!t.class||!!(t.module||t.package)), 'Expected one source and explicit page injection for classes');
type Tool = z.infer<typeof toolSchema>;

function own(value:unknown, key:string):unknown {
  if(!value || (typeof value!=='object' && typeof value!=='function')) return;
  return Object.getOwnPropertyDescriptor(value,key)?.value;
}

function moduleUrl(tool:Tool, root:string) {
  if(tool.package) {
    const file = createRequire(join(root,'package.json')).resolve(tool.package);
    if(!isAbsolute(file)) throw Error('Expected an installed tool package');
    return pathToFileURL(file).href;
  }
  return pathToFileURL(toolFile(root,tool.module!)).href;
}

async function localTool<T>(name:string,work:()=>T|Promise<T>):Promise<T> {
  try { return await work(); }
  catch(error) {
    const failure=Error('Tool '+name+' failed. Verify the call outcome before retrying.');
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

const privateKey=/password|passwd|passcode|secret|token|authorization|cookie|credential|api[-_ ]?key|private[-_ ]?key|session[-_ ]?id|^pwd$/i;
const privateText=/\b(?:bearer|basic)\s+\S+|(?:password|passwd|passcode|token|secret|authorization|cookie|api[-_ ]?key)["']?\s*[:=]|\$\{(?:env|secret)\.|https?:\/\/(?:[^\s/]*@|\S*[?#])|-----BEGIN [\w ]*PRIVATE KEY-----/i;

// Produce a canonical JSON snapshot, without invoking getters or serialization hooks.
export function aiJson(value:unknown, sensitive:Set<string>,limit:number):string {
  const invalid=()=>Error('Unsafe AI tool data');
  const oversized=()=>new RangeError('Oversized AI tool data');
  let budget=limit, nodes=4096;
  function check(text:string) {
    budget-=Buffer.byteLength(text);
    if(budget<0) throw oversized();
    if(privateText.test(text)) throw invalid();
    for(const secret of sensitive) if(secret&&text.includes(secret)) throw invalid();
  }
  function visit(v:unknown,depth:number):unknown {
    if(depth>16||--nodes<0) throw oversized();
    if(typeof v==='string'||typeof v==='number'&&Number.isFinite(v)) {
      check(String(v));
      return v;
    }
    if(v===null||typeof v==='boolean') return v;
    if(typeof v!=='object'||types.isProxy(v)) throw invalid();
    const array=Array.isArray(v);
    const proto=Object.getPrototypeOf(v);
    if(array ? proto!==Array.prototype : proto!==Object.prototype&&proto!==null) throw invalid();
    const keys=Reflect.ownKeys(v);
    if(keys.length>nodes+1) throw oversized();
    function field(key:string) {
      const desc=Object.getOwnPropertyDescriptor(v!,key);
      if(!desc?.enumerable||!('value' in desc)) throw invalid();
      return visit(desc.value,depth+1);
    }
    if(array) {
      if(keys.length!==v.length+1) throw invalid();
      return Array.from({length:v.length},(_,i)=>field(String(i)));
    }
    return Object.fromEntries(keys.map(key=>{
      if(typeof key!=='string'||privateKey.test(key)||['__proto__','prototype','constructor','toJSON'].includes(key)) throw invalid();
      check(key);
      return key;
    }).sort().map(key=>[key,field(key)]));
  }
  const json=JSON.stringify(visit(value,0));
  if(Buffer.byteLength(json)>limit) throw oversized();
  return json;
}

export function collectCredentials(secrets:Set<string>,...sources:unknown[]) {
  for(const source of sources) {
    if(source&&typeof source==='object') for(const [key,value] of Object.entries(source)) {
      if(privateKey.test(key)&&typeof value==='string'&&value) {
        secrets.add(value);
        secrets.add(value.replace(/^(?:bearer|basic)\s+/i,''));
      }
    }
  }
}

/** Per-user registry. Only construct after the caller has granted project tool execution. */
export function createTools(project:Fields, root:string, signal:AbortSignal) {
  const workspace=realpathSync(root);
  const clients=new Map<string,Promise<Client>>();
  const sessions=new Map<Client,StdioClientTransport|StreamableHTTPClientTransport>();
  const pages=new WeakMap<object,Map<string,object>>();
  const lifetime=new AbortController();
  const active=AbortSignal.any([signal,lifetime.signal]);
  const tasks=new Set<Promise<unknown>>();
  let closing:Promise<void>|undefined;

  function connect(alias:string, timeout:number) {
    const prior=clients.get(alias);
    if(prior) return prior;
    const parsed=serverSchema.safeParse(own(own(project.mcp,'servers'),alias));
    if(!parsed.success) throw Error('Invalid or missing MCP server '+alias);
    const {expectedVersion,...spec}=parsed.data;
    const transport='command' in spec ?
      new StdioClientTransport({...spec,cwd:workspace,stderr:'ignore'}) :
      new StreamableHTTPClientTransport(new URL(spec.url),{requestInit:{headers:spec.headers,redirect:'error'}});
    const client=new Client({name:'miniperf',version:'1'});
    sessions.set(client,transport);
    const connected=client.connect(transport,{signal:active,timeout}).then(()=>{
      if(expectedVersion!==undefined&&client.getServerVersion()?.version!==expectedVersion)
        throw new VersionMismatch();
      return client;
    });
    clients.set(alias,connected);
    return connected;
  }

  // Only for explicitly requested discovery. Do not cache or compile a server's
  // output schemas while inspecting its advertised capabilities.
  async function discover(alias:string,timeout:number) {
    const signal=AbortSignal.any([active,AbortSignal.timeout(timeout)]);
    try {
      const client=await interruptible(signal,()=>connect(alias,timeout));
      const methods:McpTool[]=[];
      const seen=new Set<string>();
      let cursor:string|undefined;
      do {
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
      return {version:client.getServerVersion()?.version,methods};
    } catch(error) {
      if(error instanceof VersionMismatch)throw error;
      throw Error('MCP discovery failed. Check connectivity, server limits and credentials.');
    }
  }

  async function invoke(namespace:string,method:string,tool:Tool,args:Fields,ctx:Fields,aborted:AbortSignal,ai:boolean) {
    const name=namespace+'.'+method;
    const selection=own(tool.functions,method) as {parameters?:string[]}|undefined;
    if(tool.functions && !selection) throw Error('Undeclared tool '+name);
    if(tool.python) return callExternal({python:tool.python,interpreter:tool.interpreter},workspace,name,method,args,aborted);
    if(tool.command) return callExternal({command:tool.command,args:tool.args},workspace,name,method,args,aborted);
    if(tool.http) return callExternal({http:tool.http,headers:tool.headers},workspace,name,method,args,aborted);
    if(tool.mcp) {
      try {
        const client=await connect(tool.mcp,tool.timeoutMs??60000);
        aborted.throwIfAborted();
        const result=await client.callTool({name:method,arguments:args},undefined,{signal:aborted,timeout:tool.timeoutMs});
        if(result.isError) throw Error();
        if(result.structuredContent) return result.structuredContent;
        const content=result.content;
        if(!Array.isArray(content)) throw Error();
        if(ai) {
          if(content.some(block=>block.type!=='text')) throw Error();
          return content.map(block=>block.text).join('\n');
        }
        if(content.length===1 && content[0].type==='text') return content[0].text;
        return content;
      } catch(error) {
        aborted.throwIfAborted();
        if(error instanceof VersionMismatch)throw error;
        throw Error('MCP tool '+name+' failed. Verify the server and call outcome before retrying.');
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
      return localTool(name,()=>Reflect.apply(fn,instance,params?params.map(k=>args[k]):[args]));
    }
    const fn=own(mod,method)??own(mod.default,method);
    if(typeof fn!=='function') throw Error('Unknown function '+name);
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

  async function execute({namespace,method,tool}:ReturnType<typeof lookup>,args:Fields,context:Fields,ai=false) {
    active.throwIfAborted();
    const aborted=AbortSignal.any([active,AbortSignal.timeout(tool.timeoutMs??60000)]);
    const work=()=>invoke(namespace,method,tool,args,context,aborted,ai);
    // External tools own cancellation and wait for the real process to be reaped.
    if(tool.python||tool.command||tool.http) {
      const task=work();
      tasks.add(task);
      try { return await task; }
      finally { tasks.delete(task); }
    }
    return interruptible(aborted,work);
  }

  async function call(name:string,args:Fields,context:Fields) {
    active.throwIfAborted();
    return execute(lookup(name),args,context);
  }

  /** One grant per step. Only the exact requested, opted-in methods can run. */
  function aiAccess(names:string[],context:Fields,sensitive:string[]=[]) {
    active.throwIfAborted();
    const denied=()=>Error('AI tool access denied. Request an exact namespace.method with ai: true.');
    const grants=new Map<string,ReturnType<typeof lookup>>();
    const secrets=new Set(sensitive.filter(Boolean));
    if(!Array.isArray(names)||names.length>64) throw denied();
    for(const name of names) {
      if(typeof name!=='string'||name.length>128||!/^[\w-]+(?:\.[\w-]+)+$/.test(name)) throw denied();
      let grant;
      try { grant=lookup(name); } catch { throw denied(); }
      const {tool,method}=grant;
      if(own(own(tool.functions,method),'ai')!==true) throw denied();
      const server=tool.mcp?own(own(project.mcp,'servers'),tool.mcp):undefined;
      collectCredentials(secrets,tool.headers,own(server,'headers'),own(server,'env'));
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
        attempt=execute(grant,JSON.parse(input),context,true).then(
          output=>aiJson(output,secrets,16384),
          error=>{
            if(error instanceof VersionMismatch)throw error;
            throw Error('AI tool failed. Verify the call outcome before retrying.');
          }
        );
        attempts.set(key,attempt);
      }
      const output=await attempt;
      active.throwIfAborted();
      return JSON.parse(output);
    }
    return {names:[...grants.keys()],call:request};
  }

  function close() {
    if(!closing) {
      lifetime.abort();
      const release=Promise.allSettled(Array.from(sessions,async ([client,transport])=>{
        try {
          if(transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
            await interruptible(AbortSignal.timeout(5000),()=>transport.terminateSession());
          }
        } finally {
          await client.close();
        }
      }));
      closing=Promise.all([release,Promise.allSettled(tasks)]).then(([results])=>{
        if(results.some(result=>result.status==='rejected')) throw Error('MCP session cleanup was incomplete');
      });
    }
    return closing;
  }
  return {call,aiAccess,discover,close};
}
