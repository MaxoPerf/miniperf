import { parentPort, workerData } from 'node:worker_threads';
import { describeMcpReadTool, type McpReadTool } from '@maxoperf/miniperf-sdk';
import { loadPlugins } from './plugins.js';

const transferLimit = 64 * 1024;
export type ToolListing = Omit<McpReadTool,'evaluate'> & {key:string; packageName:string};
export interface WorkerRequest {
  workspace:string; packages:readonly string[];
  call?: {tool:ToolListing; options:Record<string,unknown>; data:Record<string,unknown>};
}
async function execute(request: WorkerRequest, signal: AbortSignal) {
  const {registry,resolved} = await loadPlugins({projectDir:request.workspace,packages:request.packages,capabilities:['mcp:read']});
  if (request.call) {
    const {tool,options,data} = request.call;
    const contribution = registry.mcpTools.get(tool.key);
    if (!contribution) throw new Error('Installed plugin no longer provides the selected tool');
    const {key,packageName,...listed} = tool;
    if (JSON.stringify(describeMcpReadTool(contribution)) !== JSON.stringify(listed)) throw new Error('Installed tool definition changed; restart the MCP server');
    const output = await contribution.evaluate(options,{data,signal});
    if (!output || typeof output !== 'object' || Array.isArray(output)) throw new Error('MCP tool must return a JSON object');
    return output;
  }
  if (registry.mcpTools.size > 64) throw new Error('MCP session exceeds 64 plugin tools');
  const listed:ToolListing[] = [];
  for (const plugin of resolved) {
    const entries = [...registry.mcpTools].filter(([key])=>key.startsWith(plugin.id+':'));
    if (!entries.length) throw new Error(`Package ${plugin.package} declares no MCP read tools`);
    for (const [key,tool] of entries) listed.push({key,packageName:plugin.package,...describeMcpReadTool(tool)});
  }
  return listed;
}
if (parentPort) {
  const controller = new AbortController();
  parentPort.on('message',() => controller.abort());
  try {
    const result = JSON.stringify(await execute(workerData,controller.signal));
    if (Buffer.byteLength(result) > transferLimit) throw new Error('MCP extension output exceeds 64 KiB');
    parentPort.postMessage({result});
  } catch (error) {
    parentPort.postMessage({error:error instanceof Error ? error.message.slice(0,512) : 'Plugin failed'});
  } finally { parentPort.close(); }
}
