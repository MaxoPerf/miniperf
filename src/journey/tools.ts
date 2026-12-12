import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {z} from 'zod';
import {callExternal,toolFile} from './tool-external.js';

type Fields = Record<string, unknown>;
const strings = z.record(z.string(),z.string());
const serverSchema = z.union([
  z.strictObject({command:z.string().min(1), args:z.array(z.string()).optional(), env:strings.optional()}),
  z.strictObject({url:z.url({protocol:/^https?$/}), headers:strings.optional()})
]);
const toolSchema = z.strictObject({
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
    const spec=parsed.data;
    const transport='command' in spec ?
      new StdioClientTransport({...spec,cwd:workspace,stderr:'ignore'}) :
      new StreamableHTTPClientTransport(new URL(spec.url),{requestInit:{headers:spec.headers,redirect:'error'}});
    const client=new Client({name:'miniperf',version:'1'});
    sessions.set(client,transport);
    const connected=client.connect(transport,{signal:active,timeout}).then(()=>client);
    clients.set(alias,connected);
    return connected;
  }

  async function invoke(namespace:string,method:string,tool:Tool,args:Fields,ctx:Fields,aborted:AbortSignal) {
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
        if(content.length===1 && content[0].type==='text') return content[0].text;
        return content;
      } catch {
        aborted.throwIfAborted();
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

  async function call(name:string,args:Fields,context:Fields) {
    active.throwIfAborted();
    const [namespace, ...parts]=name.split('.');
    const method=parts.join('.');
    if(!namespace || !method || ['constructor','__proto__','prototype'].includes(method)) throw Error('Invalid tool name');
    const config=own(project.tools,namespace);
    const parsed=toolSchema.safeParse(typeof config==='string'?{module:config}:config);
    if(!parsed.success) throw Error('Invalid or missing tool '+namespace);
    const tool=parsed.data;
    const aborted=AbortSignal.any([active,AbortSignal.timeout(tool.timeoutMs??60000)]);
    const work=()=>invoke(namespace,method,tool,args,context,aborted);
    // External tools own cancellation and wait for the real process to be reaped.
    if(tool.python||tool.command||tool.http) {
      const task=work();
      tasks.add(task);
      try { return await task; }
      finally { tasks.delete(task); }
    }
    return interruptible(aborted,work);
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
  return {call,close};
}
