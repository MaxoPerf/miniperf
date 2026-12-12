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
    server.registerTool('denied',{},()=>({isError:true,content:[{type:'text',text:'private details'}]}));
    await server.connect(new StdioServerTransport());
  `);
  const registry=createTools({tools:{stock:{mcp:'local'}},mcp:{servers:{local:{command:process.execPath,args:['server.mjs']}}}},root,new AbortController().signal);
  t.after(()=>registry.close());
  assert.deepEqual(await registry.call('stock.quantity',{},{}),{count:7});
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
  const registry=createTools({tools:{remote:{mcp:'api'}},mcp:{servers:{api:{
    url:'http://127.0.0.1:'+listener.address().port+'/mcp',headers:{Authorization:'Bearer fixture'}
  }}}},process.cwd(),new AbortController().signal);
  t.after(async()=>{ await registry.close(); await server.close(); listener.close(); listener.closeAllConnections() });
  assert.equal(await registry.call('remote.echo',{word:'abc'},{}),'abc');
  await registry.close();
  assert.equal(deleted,true);
});
