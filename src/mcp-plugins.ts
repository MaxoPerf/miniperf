import { setTimeout as delay } from 'node:timers/promises';
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { AssistantService } from './assistant/service.js';
import type { ResultFilter } from './results.js';
import type { ToolListing, WorkerRequest } from './mcp-plugin-worker.js';

async function inWorker(request:WorkerRequest, signal:AbortSignal):Promise<unknown> {
  signal.throwIfAborted();
  const worker = new Worker(new URL('./mcp-plugin-worker.js',import.meta.url), {
    workerData:request,stdout:true,stderr:true,env:{},execArgv:[],resourceLimits:{maxOldGenerationSizeMb:64},
  });
  worker.stdout.resume();
  worker.stderr.resume();
  let abort!:()=>void;
  try {
    const raw = await new Promise<string>((resolve,reject) => {
      abort = () => {worker.postMessage('abort'); reject(signal.reason);};
      signal.addEventListener('abort',abort,{once:true});
      worker.once('message',reply => {
        if (typeof reply?.result === 'string' && Buffer.byteLength(reply.result) <= 64*1024) resolve(reply.result);
        else reject(new Error(typeof reply?.error === 'string' ? reply.error.slice(0,512) : 'Invalid plugin reply'));
      });
      worker.once('error',reject);
      worker.once('exit',code => reject(new Error(`MCP extension exited before replying (status ${code})`)));
      if (signal.aborted) abort();
    });
    return JSON.parse(raw);
  } finally {
    signal.removeEventListener('abort',abort);
    if (signal.aborted) await delay(50); // Let cooperative handlers observe cancellation before terminating.
    await worker.terminate();
  }
}

export async function registerPluginTools(server:McpServer, service:AssistantService, workspace:string,
  packages:readonly string[], filter:z.ZodType<ResultFilter>) {
  if (!packages.length) return;
  if (packages.length > 16) throw new Error('MCP session exceeds 16 plugin packages');
  const tools = await inWorker({workspace,packages},AbortSignal.timeout(10000)) as ToolListing[];
  const names = new Set<string>();
  let active = 0;
  for (const tool of tools) {
    const name = 'plugin.'+tool.key.replace(':','.');
    if (name.length > 128 || names.has(name)) throw new Error(`Invalid or duplicate MCP tool name: ${name}`);
    names.add(name);
    const optionSchema = z.fromJSONSchema(tool.inputSchema);
    const common = {path:z.string().min(1).max(4096),options:optionSchema};
    const inputSchema = z.object({...common,...(tool.source === 'results' ? {filter:filter.optional()} : {})}).strict();
    server.registerTool(name,{description:tool.description,inputSchema,annotations:{readOnlyHint:true,openWorldHint:false},
      _meta:{'miniperf/schemaVersion':tool.schemaVersion,'miniperf/package':tool.packageName}},async (args,extra) => {
      if (active >= 4) return {isError:true,content:[{type:'text',text:'Four extension calls are active; retry after a call completes'}]};
      active++;
      const signal = AbortSignal.any([extra.signal,AbortSignal.timeout(5000)]);
      try {
        signal.throwIfAborted();
        if (Buffer.byteLength(JSON.stringify(args)) > 16384) throw new Error('MCP extension input exceeds 16 KiB');
        let data:Record<string,unknown>;
        if (tool.source === 'results') {
          data = (await service.results(args.path,args.filter as ResultFilter|undefined)).summary as Record<string,unknown>;
        } else {
          const {valid,diagnostics} = await service.validate(args.path);
          data = {valid,diagnostics};
        }
        if (Buffer.byteLength(JSON.stringify(data)) > 64*1024) throw new Error('Selected data exceeds 64 KiB');
        const result = await inWorker({workspace,packages:[tool.packageName],call:{tool,options:args.options as Record<string,unknown>,data}},signal);
        if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error('MCP tool must return a JSON object');
        return {structuredContent:result as Record<string,unknown>,content:[{type:'text',text:JSON.stringify(result)}]};
      } catch (error) {
        return {isError:true,content:[{type:'text',text:error instanceof Error ? error.message.slice(0,512) : 'MCP extension failed'}]};
      } finally { active--; }
    });
  }
}
