import {realpathSync} from 'node:fs';
import {createRequire} from 'node:module';
import {isAbsolute, join, relative, resolve, sep} from 'node:path';
import {pathToFileURL} from 'node:url';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {z} from 'zod';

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
  class:z.string().optional(),
  inject:z.tuple([z.literal('page')]).optional(),
  description:z.string().optional(),
  timeoutMs:z.number().int().positive().max(2147483647).optional(),
  functions:z.record(z.string(),z.strictObject({
    parameters:z.array(z.string()).optional(),
    description:z.string().optional(),
    ai:z.boolean().optional()
  })).optional()
}).refine(t=>[t.module,t.package,t.mcp].filter(Boolean).length===1 &&
  Boolean(t.class)===Boolean(t.inject) && !(t.class && t.mcp), 'Expected one source and explicit page injection for classes');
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
  const file=realpathSync(resolve(root,tool.module!));
  const path=relative(root,file);
  if(isAbsolute(path) || path==='..' || path.startsWith('..'+sep)) throw Error('Tool module is outside workspace');
  return pathToFileURL(file).href;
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
    const mod=await import(moduleUrl(tool,workspace));
    aborted.throwIfAborted();
    if(tool.class) {
      const page=ctx.page??(typeof ctx.getPage==='function' ? await ctx.getPage() : undefined);
      aborted.throwIfAborted();
      if(!page || typeof page!=='object') throw Error('Tool '+name+' requires a live page');
      const ctor=own(mod,tool.class);
      if(typeof ctor!=='function') throw Error('Missing page class for '+name);
      let instances=pages.get(page);
      if(!instances) pages.set(page,instances=new Map());
      if(!instances.has(namespace)) instances.set(namespace,Reflect.construct(ctor,[page]));
      const instance=instances.get(namespace)!;
      const fn=own(instance,method)??own(ctor.prototype,method);
      if(typeof fn!=='function') throw Error('Unknown page method '+name);
      const params=selection?.parameters;
      if(params && (Object.keys(args).length!==params.length || params.some(key=>!Object.hasOwn(args,key)))) {
        throw Error('Arguments do not match '+name);
      }
      return Reflect.apply(fn,instance,params?params.map(k=>args[k]):[args]);
    }
    const fn=own(mod,method)??own(mod.default,method);
    if(typeof fn!=='function') throw Error('Unknown function '+name);
    return fn(args,{...ctx,signal:aborted});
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
    return interruptible(aborted,()=>invoke(namespace,method,tool,args,context,aborted));
  }

  function close() {
    if(!closing) {
      lifetime.abort();
      closing=Promise.allSettled(Array.from(sessions,async ([client,transport])=>{
        try {
          if(transport instanceof StreamableHTTPClientTransport && transport.sessionId) {
            await interruptible(AbortSignal.timeout(5000),()=>transport.terminateSession());
          }
        } finally {
          await client.close();
        }
      })).then(results=>{
        if(results.some(result=>result.status==='rejected')) throw Error('MCP session cleanup was incomplete');
      });
    }
    return closing;
  }
  return {call,close};
}
