import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, rm, writeFile, symlink} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createTools} from '../dist/journey/tools.js';

async function workspace(t) {
  const root = await mkdtemp(join(process.cwd(), '.journey-tools-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  return root;
}

test('direct exports and page objects share the caller page and isolate different pages', async t => {
  const root = await workspace(t);
  await writeFile(join(root,'shop.mjs'),`
    export const create = ({email},ctx) => ({email,who:ctx.user.id});
    export class Cart {
      constructor(page) { this.page = page; this.count = 0 }
      add(name) { this.page.product = name; return ++this.count }
    }
  `);
  const registry = createTools({tools:{
    shop:'./shop.mjs',
    cart:{module:'./shop.mjs',class:'Cart',inject:['page'],functions:{add:{parameters:['name']}}}
  }},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.deepEqual(await registry.call('shop.create',{email:'abc'},{user:{id:42}}),{email:'abc',who:42});
  const page = {};
  assert.equal(await registry.call('cart.add',{name:'dress'},{page}),1);
  assert.equal(page.product,'dress');
  const lazy={};
  assert.equal(await registry.call('cart.add',{name:'hat'},{getPage:async()=>lazy}),1);
  assert.equal(lazy.product,'hat');
  assert.equal(await registry.call('cart.add',{name:'shoe'},{page}),2);
  assert.equal(await registry.call('cart.add',{name:'sock'},{page:{}}),1);
  await assert.rejects(registry.call('cart.add',{name:'hat'},{}),/page/);
  await assert.rejects(registry.call('cart.constructor',{}, {page}));
  await assert.rejects(registry.call('shop.toString',{}, {}));
  await registry.close();
  await assert.rejects(registry.call('shop.create',{}, {}));
});

test('rejects workspace escape and interrupts an outstanding tool',async t=>{
  const root=await workspace(t);
  const c=new AbortController();
  await writeFile(join(root,'wait.mjs'),'export async function wait(){return new Promise(()=>{})}');
  await symlink(join(process.cwd(),'package.json'),join(root,'external.mjs'));
  const registry=createTools({tools:{shop:'./wait.mjs',other:'./external.mjs'}},root,c.signal);
  t.after(()=>registry.close());
  await assert.rejects(registry.call('other.run',{},{}),/workspace/);
  const pending=registry.call('shop.wait',{},{});
  setTimeout(()=>c.abort(),50);
  await assert.rejects(pending,/abort/i);
});

test('MCP stdio server calls return structured values and error results fail the step', async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'server.mjs'),`
    import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
    import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
    const server=new McpServer({name:'fixture',version:'1'});
    server.registerTool('quantity',{},()=>({structuredContent:{count:7},content:[]}));
    server.registerTool('image',{},()=>({content:[{type:'image',data:'eA==',mimeType:'image/png'}]}));
    server.registerTool('private',{},()=>({content:[{type:'text',text:'key value xyzzy'}]}));
    server.registerTool('denied',{},()=>({isError:true,content:[{type:'text',text:'private details'}]}));
    await server.connect(new StdioServerTransport());
  `);
  const registry=createTools({tools:{stock:{mcp:'local',functions:{quantity:{ai:true},image:{ai:true},private:{ai:true},denied:{}}}},mcp:{servers:{local:{command:process.execPath,args:['server.mjs']}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.deepEqual(await registry.call('stock.quantity',{},{}),{count:7});
  const access=registry.aiAccess(['stock.quantity'],{});
  assert.deepEqual(await access.call('stock.quantity',{}),{count:7});
  const unsafe=registry.aiAccess(['stock.image','stock.private'],{},['xyzzy']);
  await assert.rejects(unsafe.call('stock.image',{}),/AI/);
  await assert.rejects(unsafe.call('stock.private',{}),/AI/);
  assert.throws(()=>registry.aiAccess(['stock.denied'],{}),/AI/);
  await assert.rejects(registry.call('stock.denied',{},{}), error=>/stock.denied/.test(error.message)&&!error.message.includes('private details'));
});

test('MCP streamable HTTP sends configured auth and structured arguments',async t=>{
  const server=new McpServer({name:'http',version:'1'});
  server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>({content:[{type:'text',text:word}]}));
  const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID()});
  await server.connect(transport);
  let deleted=false;
  const listener=createServer((req,res)=>{
    if(req.headers.authorization!=='Bearer fixture'){ res.writeHead(403).end(); return }
    if(req.method==='DELETE') deleted=true;
    void transport.handleRequest(req,res);
  });
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  const registry=createTools({tools:{remote:{mcp:'api',functions:{echo:{ai:true}}}},mcp:{servers:{api:{
    url:'http://127.0.0.1:'+listener.address().port+'/mcp',headers:{Authorization:'Bearer fixture'}
  }}}},process.cwd(),new AbortController().signal);
  t.after(async()=>{ await registry.close(); await server.close(); listener.close(); listener.closeAllConnections() });
  assert.equal(await registry.call('remote.echo',{word:'abc'},{}),'abc');
  const access=registry.aiAccess(['remote.echo'],{});
  assert.equal(await access.call('remote.echo',{word:'ready'}),'ready');
  await assert.rejects(access.call('remote.echo',{word:'Bearer fixture'}),/AI/);
  await registry.close();
  assert.equal(deleted,true);
});

test('AI access needs an explicit method grant and a per-step request, with no replay on retry',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'shop.mjs'),`
    export const update=({n},ctx)=>({count:++ctx.state.count,id:ctx.user.id,n});
    export function fail(_,ctx){ctx.state.count++; throw Error('private data')}
    export const hidden=()=>true;
  `);
  const registry=createTools({tools:{
    shop:{module:'shop.mjs',functions:{update:{ai:true},fail:{ai:true,parameters:[]},hidden:{ai:false},ignored:{}}},
    other:'shop.mjs'
  }},root,new AbortController().signal);
  t.after(()=>registry.close());
  for(const name of ['shop','*.update','shop.*','shop.hidden','shop.ignored','shop.nope','other.update','shop.toString','shop.constructor']) {
    assert.throws(()=>registry.aiAccess([name],{}),/AI/);
  }
  const state={count:0};
  const context={state,user:{id:5}};
  assert.throws(()=>registry.aiAccess(['shop.update'],context,['shop.update']),/AI/);
  const access=registry.aiAccess(['shop.update','shop.update'],context);
  assert.deepEqual(access.names,['shop.update']);
  access.names.push('shop.fail');
  await assert.rejects(access.call('shop.fail',{}),/AI/);
  assert.equal(state.count,0);
  const a=access.call('shop.update',{n:2,x:1});
  const b=access.call('shop.update',{x:1,n:2});
  const result=await a;
  assert.deepEqual(result,{count:1,id:5,n:2});
  result.id=42;
  assert.deepEqual(await b,{count:1,id:5,n:2});
  assert.equal((await access.call('shop.update',{n:3})).count,2);
  const second=registry.aiAccess(['shop.fail'],context);
  await assert.rejects(second.call('shop.fail',{extra:true}),/AI/);
  assert.equal(state.count,2);
  for(let i=0;i<2;i++) await assert.rejects(second.call('shop.fail',{}),e=>/AI/.test(e.message)&&!e.message.includes('private'));
  assert.equal(state.count,3);
  assert.equal(await registry.call('shop.hidden',{},{}),true);
  await registry.close();
  await assert.rejects(access.call('shop.update',{n:3}),/abort/i);
});

test('AI boundary rejects unsafe data without reading getters, executing invalid calls or leaking errors',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'answer.mjs'),`
    export function read(_,ctx){ctx.state.count++;return ctx.state.value}
  `);
  const registry=createTools({tools:{shop:{module:'answer.mjs',functions:{read:{ai:true}}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  const state={count:0};
  const access=registry.aiAccess(['shop.read'],{state},['private']);
  const denied=e=>/AI/.test(e.message)&&!e.message.includes('private');
  for(const args of [null,[],{input:'private'},JSON.parse('{"__proto__":{}}'),{password:'value'}]) {
    await assert.rejects(access.call('shop.read',args),denied);
  }
  assert.equal(state.count,0);
  let read=false;
  const cyclic={};
  cyclic.self=cyclic;
  await assert.rejects(access.call('shop.read',{text:'x'.repeat(8192)}),RangeError);
  const invalid=[{nested:[{apiKey:'s'}]},'text private','Bearer abc','{"token":"abc"}','https://a.com/?key=abc',
    Buffer.from('blob'),1n,Infinity,undefined,cyclic,{get x(){read=true}},'x'.repeat(100000)];
  for(const [index,value] of invalid.entries()) {
    state.value=value;
    await assert.rejects(access.call('shop.read',{index}),denied);
    await assert.rejects(access.call('shop.read',{index}),denied);
  }
  assert.equal(state.count,invalid.length);
  assert.equal(read,false);
});
