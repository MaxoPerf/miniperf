// tier: integration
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
  const root=await mkdtemp(join(process.cwd(),'.journey-tools-neg-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}

async function peer(t,version,register) {
  const server=new McpServer({name:'neg',version});
  register(server);
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
  await server.connect(transport);
  const listener=createServer((req,res)=>{void transport.handleRequest(req,res)});
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(async()=>{await server.close();listener.close();listener.closeAllConnections()});
  return 'http://127.0.0.1:'+listener.address().port+'/mcp';
}
const echo=server=>server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>({content:[{type:'text',text:word}]}));
const project=(url,expectedVersion,functions={echo:{ai:true}})=>({tools:{remote:{mcp:'api',functions}},
  mcp:{servers:{api:{url,...(expectedVersion&&{expectedVersion})}}}});
const open=(t,root,config)=>{
  const registry=createTools(config,root,new AbortController().signal);
  t.after(()=>registry.close().catch(()=>{}));
  return registry;
};

test('version drift: a server release other than expectedVersion is refused, and stays refused',async t=>{
  const root=await workspace(t);
  const url=await peer(t,'2.0.0',echo);
  const drifted=open(t,root,project(url,'1.0.0'));
  for(let n=0;n<2;n++)
    await assert.rejects(drifted.call('remote.echo',{word:'x'},{}),/version mismatch/);
  // Control: the same server is accepted when the pin matches, so the refusal is the pin and not the peer.
  const pinned=open(t,root,project(await peer(t,'2.0.0',echo),'2.0.0'));
  assert.equal(await pinned.call('remote.echo',{word:'ok'},{}),'ok');
});

test('version drift is also refused for discovery, never for an unpinned server',async t=>{
  const root=await workspace(t);
  const url=await peer(t,'2.0.0',echo);
  await assert.rejects(open(t,root,project(url,'1.0.0')).discover('api',5000),/version mismatch/);
  const free=await peer(t,'2.0.0',echo);
  assert.equal((await open(t,root,project(free)).discover('api',5000)).version,'2.0.0');
});

test('malformed MCP output fails as invalid_output without exposing the peer text',async t=>{
  const root=await workspace(t);
  const register=server=>{
    server.registerTool('image',{},()=>({content:[{type:'image',data:'U0VDUkVU',mimeType:'image/png'}]}));
    server.registerResource('blob','file:///blob',{},()=>({contents:[{uri:'file:///blob',blob:'U0VDUkVU',mimeType:'application/octet-stream'}]}));
    server.registerResource('two','file:///two',{},()=>({contents:[{uri:'file:///two',text:'a'},{uri:'file:///two',text:'b'}]}));
  };
  const url=await peer(t,'1.0.0',register);
  const registry=open(t,root,project(url,undefined,{image:{ai:true},blob:{resource:'file:///blob'},two:{resource:'file:///two'}}));
  // A non-text block cannot reach a model: the AI path rejects it.
  await assert.rejects(registry.aiAccess(['remote.image'],{}).call('remote.image',{}),/AI tool failed/);
  // Resources must be exactly one text item.
  for(const name of ['blob','two'])
    await assert.rejects(registry.call('remote.'+name,{},{}),e=>e.code==='invalid_output'&&!/SECRET|U0VDUkVU/.test(e.message));
  // Control: well-formed output on the same server still works.
  const good=open(t,root,project(await peer(t,'1.0.0',register),undefined,{image:{}}));
  const blocks=await good.call('remote.image',{},{});
  assert.equal(blocks[0].type,'image');
});

test('bounded recursion: a tool gets no registry handle, and its output is data, not a further call',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'loop.mjs'),
    'export const seen=(a,ctx)=>({keys:Object.keys(ctx).sort(),call:typeof ctx.call,tools:typeof ctx.tools,next:{call:"loop.seen",with:{}}});');
  const registry=open(t,root,{tools:{loop:{module:'loop.mjs',functions:{seen:{ai:true}}}}});
  const state={runs:0};
  const result=await registry.aiAccess(['loop.seen'],{state}).call('loop.seen',{});
  assert.equal(result.call,'undefined');
  assert.equal(result.tools,'undefined');
  // The returned call-shaped value is inert: nothing re-enters the registry.
  assert.deepEqual(result.next,{call:'loop.seen',with:{}});
  // Control: the 32-call bound still stops a model that keeps asking.
  const access=registry.aiAccess(['loop.seen'],{});
  for(let n=0;n<32;n++)await access.call('loop.seen',{n});
  await assert.rejects(access.call('loop.seen',{n:32}),/AI tool call limit reached/);
});

// Bug: a subprocess could finish the operation and lose its result while encoding or buffering it.
// Fix: classify rejected output after dispatch separately from launch errors and explicit failures.
test('external AI tools distinguish missing results from failures before or during execution',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.py'),`
def reserve():
    return b"synthetic-private-output"

def stop():
    raise SystemExit(17)
`);
  const functions={reserve:{ai:true}};
  const command=source=>({command:process.execPath,args:['-e','require("node:fs").readFileSync(0);'+source],functions});
  const registry=open(t,root,{tools:{
    large:command('process.stdout.write("x".repeat(1048577))'),
    malformed:command('process.stdout.write("synthetic-private-output")'),
    python:{python:'shop.py',functions:{...functions,stop:{ai:true}}},
    denied:command('process.exit(17)'),
    missing:{command:'./no-such-command',functions},
    invalid:{http:'http://127.0.0.1:1/#invalid',functions},
  }});
  for(const method of ['denied.reserve','python.stop'])
    await assert.rejects(registry.call(method,{},{}),{code:'tool_error',message:/exited with code 17/});
  for(const [names,expected] of [[['large','malformed','python'],'UncertainError'],[['denied','missing','invalid'],'Error']]){
    for(const name of names){
      const method=name+'.reserve';
      const access=registry.aiAccess([method],{});
      await assert.rejects(access.call(method,{}),error=>error.name===expected&&!error.message.includes('synthetic-private-output'),name);
    }
  }
});

// Bug: the caller's cancellation reason could carry a code reserved for a peer refusal.
// Fix: only the adapter receiving a refusal can classify it, never a caller's exception.
test('a caller-supplied abort code cannot resolve a dispatched tool',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.mjs'),`
    export async function reserve(_,ctx){ctx.started();await new Promise(()=>{});}
  `);
  for(const code of ['tool_error','protocol_error']){
    const stop=new AbortController();
    const registry=createTools({tools:{shop:{module:'shop.mjs',functions:{reserve:{ai:true}}}}},root,stop.signal);
    try {
      const {promise,resolve}=Promise.withResolvers();
      const access=registry.aiAccess(['shop.reserve'],{started:resolve});
      const result=access.call('shop.reserve',{});
      await promise;
      stop.abort(Object.assign(Error('synthetic-value'),{code}));
      await assert.rejects(result,error=>error.name==='UncertainError'&&!error.message.includes('synthetic-value'));
    } finally {await registry.close();}
  }
});
