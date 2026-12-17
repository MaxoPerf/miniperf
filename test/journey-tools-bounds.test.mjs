import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createTools} from '../dist/journey/tools.js';

async function workspace(t) {
  const root=await mkdtemp(join(process.cwd(),'.journey-tools-bounds-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

test('one AI step stops at 32 distinct tool calls and runs no 33rd effect',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.mjs'),'export const bump=({n},ctx)=>({count:++ctx.state.count,n});');
  const registry=createTools({tools:{shop:{module:'shop.mjs',functions:{bump:{ai:true}}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  const state={count:0};
  const access=registry.aiAccess(['shop.bump'],{state});
  for(let n=0;n<32;n++)await access.call('shop.bump',{n});
  assert.equal(state.count,32);
  await assert.rejects(access.call('shop.bump',{n:32}),/AI tool call limit reached/);
  assert.equal(state.count,32);
  // A repeat of an earlier call is served from the step's cache, not executed again.
  assert.equal((await access.call('shop.bump',{n:0})).count,1);
  assert.equal(state.count,32);
});

test('a step cannot be granted more than 64 methods',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'m.mjs'),Array.from({length:70},(_,i)=>'export const f'+i+'=()=>1;').join('\n'));
  const functions=Object.fromEntries(Array.from({length:70},(_,i)=>['f'+i,{ai:true}]));
  const registry=createTools({tools:{m:{module:'m.mjs',functions}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.equal(registry.aiAccess(Array.from({length:64},(_,i)=>'m.f'+i),{}).names.length,64);
  assert.throws(()=>registry.aiAccess(Array.from({length:65},(_,i)=>'m.f'+i),{}),/AI tool access denied/);
});

async function mcpServer(t,token) {
  const server=new McpServer({name:'auth',version:'1'});
  server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>({content:[{type:'text',text:word}]}));
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
  await server.connect(transport);
  const listener=createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer '+token){res.writeHead(401).end('denied');return}
    void transport.handleRequest(req,res);
  });
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(async()=>{await server.close();listener.close();listener.closeAllConnections()});
  return listener;
}

const remote=(listener,authorization)=>({tools:{remote:{mcp:'api',functions:{echo:{ai:true}}}},
  mcp:{servers:{api:{url:'http://127.0.0.1:'+listener.address().port+'/mcp',headers:{Authorization:authorization}}}}});

test('MCP calls and discovery fail with a generic error and never echo the configured credential',async t=>{
  const listener=await mcpServer(t,'right-token');
  const good=createTools(remote(listener,'Bearer right-token'),process.cwd(),new AbortController().signal);
  t.after(()=>good.close().catch(()=>{}));
  assert.equal(await good.call('remote.echo',{word:'ok'},{}),'ok');
  const bad=createTools(remote(listener,'Bearer wrong-secret'),process.cwd(),new AbortController().signal);
  t.after(()=>bad.close().catch(()=>{}));
  for(const attempt of [()=>bad.call('remote.echo',{word:'x'},{}),()=>bad.discover('api',2000)]) {
    await assert.rejects(attempt(),error=>error instanceof Error&&!/wrong-secret|right-token/.test(error.message+(error.cause??'')));
  }
});

test('a server that disappears fails the call with an error instead of hanging',{timeout:20000},async t=>{
  const listener=await mcpServer(t,'tok');
  const registry=createTools(remote(listener,'Bearer tok'),process.cwd(),new AbortController().signal);
  t.after(()=>registry.close().catch(()=>{}));
  assert.equal(await registry.call('remote.echo',{word:'up'},{}),'up');
  listener.close();
  listener.closeAllConnections();
  await assert.rejects(registry.call('remote.echo',{word:'down'},{}),Error);
});
