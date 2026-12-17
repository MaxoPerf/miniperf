import type {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {CliArgumentError} from '../arguments.js';
import {freeOrigin,freeRuntimeAllowance} from '../journey/free-runtime.js';
import {freeAllowanceSchemas} from '../schemas/mcp-free-allowance.js';

export function registerFreeAllowance(server:McpServer,origin:string){
  try {
    if(typeof origin!=='string')throw Error();
    freeOrigin(origin);
  }catch{
    throw new CliArgumentError('--allow-free-check requires an HTTPS origin or loopback HTTP');
  }
  const session=new AbortController();
  const previous=server.server.onclose;
  server.server.onclose=()=>{session.abort();previous?.();};
  const {input,output}=freeAllowanceSchemas.free_runtime_allowance;
  const failure=(error:string)=>({isError:true,content:[{type:'text' as const,text:JSON.stringify({error})}]});
  let pending=false;
  server.registerTool('free_runtime_allowance',{
    description:'Check current anonymous runtime AI capacity at the startup origin. Sends one GET without project data or credentials. Does not reserve capacity, evaluate AI or start a test.',
    annotations:{readOnlyHint:true,openWorldHint:true},
    inputSchema:input,outputSchema:output
  },async ({schemaVersion},extra)=>{
    if(pending)return failure('A free runtime check is already pending.');
    pending=true;
    try {
      const signal=AbortSignal.any([extra.signal,session.signal]);
      const allowance=await freeRuntimeAllowance({origin,signal});
      signal.throwIfAborted();
      const structuredContent=output.parse({schemaVersion,startsTest:false,...allowance});
      return {structuredContent,content:[{type:'text' as const,text:JSON.stringify(structuredContent)}]};
    }catch{
      return failure('Free runtime allowance unavailable. Check the configured origin.');
    }finally{pending=false;}
  });
}
