// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {createTools} from '../dist/journey/tools.js';
import {createProvider} from '../dist/journey/provider.js';
import {runJourney} from '../dist/index.js';
import {loadInspection} from '../dist/inspect.js';

async function workspace(t) {
  const root=await mkdtemp(join(process.cwd(),'.tool-life-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  return root;
}
async function listen(t,handler) {
  const listener=createServer(handler);
  listener.listen(0,'127.0.0.1');
  await once(listener,'listening');
  t.after(()=>{listener.closeAllConnections();listener.close();});
  return 'http://127.0.0.1:'+listener.address().port;
}
/** An MCP endpoint whose process can be "restarted", which forgets every session. */
async function mcp(t,register) {
  const sessions=new Map();
  const state={calls:0,restart(){sessions.clear();}};
  async function open(){
    const server=new McpServer({name:'fixture',version:'1'});
    register(server,state);
    const transport=new StreamableHTTPServerTransport({sessionIdGenerator:()=>crypto.randomUUID(),
      onsessioninitialized:id=>sessions.set(id,transport)});
    await server.connect(transport);
    return transport;
  }
  state.origin=await listen(t,async(req,res)=>{
    if(state.unavailable){state.unavailable=false;return res.writeHead(503).end();}
    const id=req.headers['mcp-session-id'];
    const transport=id?sessions.get(id):await open();
    if(!transport)return res.writeHead(404).end();
    void transport.handleRequest(req,res);
  });
  return state;
}
const lookup=(server,state)=>server.registerTool('lookup',{},()=>{state.calls++;return {content:[{type:'text',text:'book'}]};});
const remote=(server,functions={lookup:{}})=>({tools:{stock:{mcp:'api',functions}},mcp:{servers:{api:{url:server.origin+'/mcp'}}}});

// Bug: one rejected connection was cached and failed every later call of that user.
test('a rejected MCP connection is tried again by the next call',async t=>{
  const server=await mcp(t,lookup);
  server.unavailable=true;
  const tools=createTools(remote(server),process.cwd(),t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  await assert.rejects(tools.call('stock.lookup',{},{}),{code:'disconnected',tool:'stock.lookup'});
  assert.equal(server.calls,0);
  assert.equal(await tools.call('stock.lookup',{},{}),'book');
});

// Bug: every failed connection stayed in memory until the registry closed.
const broken={
  'an unavailable server':async t=>({url:await listen(t,(req,res)=>res.writeHead(503).end())}),
  'a stdio server that exits':async()=>({command:process.execPath,args:['-e','process.exit(1)']}),
  'a missing stdio command':async()=>({command:'./no-such-server'}),
};
/** How many clients the registry still holds when it closes. */
async function retained(t,tools) {
  const spy=t.mock.method(Client.prototype,'close');
  await tools.close();
  const count=spy.mock.callCount();
  spy.mock.restore();
  return count;
}
for(const [label,server] of Object.entries(broken)) test('failed connections to '+label+' are released at once',async t=>{
  const tools=createTools({tools:{stock:{mcp:'api'}},mcp:{servers:{api:await server(t)}}},process.cwd(),t.signal);
  for(let i=0;i<3;i++)await assert.rejects(tools.call('stock.lookup',{},{}),{tool:'stock.lookup'});
  assert.equal(await retained(t,tools),0);
});

test('closed stdio sessions are released, keeping only the live one',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'server.mjs'),`
    import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
    import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
    const server=new McpServer({name:'fixture',version:'1'});
    server.registerTool('ping',{},()=>({content:[]}));
    server.registerTool('crash',{},()=>process.exit(1));
    await server.connect(new StdioServerTransport());
  `);
  const tools=createTools({tools:{stock:{mcp:'local'}},mcp:{servers:{local:{command:process.execPath,args:['server.mjs']}}}},root,t.signal);
  for(let i=0;i<3;i++)await assert.rejects(tools.call('stock.crash',{},{}),{code:'disconnected'});
  await tools.call('stock.ping',{},{});
  assert.equal(await retained(t,tools),1);
});

// A peer that assigned a session before the handshake failed is told at once, not at close.
test('every failed handshake that was assigned a session deletes it at once',{timeout:10000},async t=>{
  let deletes=0;
  const url=await listen(t,async(req,res)=>{
    if(req.method==='DELETE'){deletes++;return res.writeHead(204).end();}
    let body='';
    for await(const chunk of req)body+=chunk;
    res.writeHead(200,{'content-type':'application/json','mcp-session-id':'assigned'});
    res.end(JSON.stringify({jsonrpc:'2.0',id:JSON.parse(body).id,
      result:{protocolVersion:'unsupported',serverInfo:{name:'broken',version:'1'},capabilities:{}}}));
  });
  const tools=createTools({tools:{stock:{mcp:'api'}},mcp:{servers:{api:{url}}}},process.cwd(),t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  for(let i=0;i<3;i++)await assert.rejects(tools.call('stock.lookup',{},{}),{tool:'stock.lookup'});
  while(deletes<3)await delay(10,undefined,{signal:t.signal});
  await tools.close();
  assert.equal(deletes,3);
});

// Bug: an ordinary tool timeout named no tool and left a receipt without a code.
test('every kind of tool that passes its timeout fails with its name and the timeout code',async t=>{
  const root=await workspace(t), receipts=[];
  await writeFile(join(root,'local.mjs'),'export const wait=()=>new Promise(()=>{})');
  await writeFile(join(root,'wait.mjs'),'setInterval(()=>{},1000)');
  const server=await mcp(t,server=>server.registerTool('wait',{},()=>new Promise(()=>{})));
  const origin=await listen(t,()=>{});
  const timeoutMs=500;
  const tools=createTools({mcp:remote(server).mcp,tools:{stock:{mcp:'api',timeoutMs},local:{module:'local.mjs',timeoutMs},
    web:{http:origin,timeoutMs},shell:{command:process.execPath,args:['wait.mjs'],timeoutMs}}},root,t.signal,{},
    receipt=>receipts.push([receipt.tool,receipt.outcome,receipt.code]));
  t.after(()=>tools.close().catch(()=>{}));
  const names=['stock.wait','local.wait','web.wait','shell.wait'];
  for(const name of names)await assert.rejects(tools.call(name,{},{}),
    {name:'TimeoutError',code:'timeout',tool:name,message:new RegExp(name.replace('.','\\.'))});
  assert.deepEqual(receipts,names.map(name=>[name,'failed','timeout']));
});

// Bug: a reply that broke the protocol schema was reported as a lost connection.
for(const [label,type,reply] of [
  ['a result of the wrong shape','application/json',id=>JSON.stringify({jsonrpc:'2.0',id,result:{content:'private detail'}})],
  ['a body that is not JSON','application/json',()=>'{private detail'],
  ['a body that is not a JSON-RPC message','application/json',()=>'{"private detail":1}'],
  ['an unexpected content type','text/html',()=>'private detail'],
]) test('an MCP reply with '+label+' is invalid_output, not a disconnect',async t=>{
  const origin=await listen(t,async(req,res)=>{
    if(req.method!=='POST')return res.writeHead(405).end();
    let body='';
    for await(const chunk of req)body+=chunk;
    const {id,method,params}=JSON.parse(body);
    if(id===undefined)return res.writeHead(202).end();
    if(method==='initialize')return res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(
      {jsonrpc:'2.0',id,result:{protocolVersion:params.protocolVersion,serverInfo:{name:'f',version:'1'},capabilities:{tools:{}}}}));
    res.writeHead(200,{'content-type':type}).end(reply(id));
  });
  const tools=createTools(remote({origin}),process.cwd(),t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  const error=await tools.call('stock.lookup',{},{}).then(()=>assert.fail(),error=>error);
  assert.deepEqual([error.tool,error.code],['stock.lookup','invalid_output']);
  assert.doesNotMatch(error.message,/private detail/);
});

// Bug: a restarted MCP server rejected the cached session for the rest of the run.
test('a lost MCP session fails one call without replay and the next call reconnects',async t=>{
  const server=await mcp(t,lookup);
  const tools=createTools(remote(server),process.cwd(),t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  assert.equal(await tools.call('stock.lookup',{},{}),'book');
  server.restart();
  await assert.rejects(tools.call('stock.lookup',{},{}),/MCP tool stock\.lookup failed/);
  assert.equal(server.calls,1);
  assert.equal(await tools.call('stock.lookup',{},{}),'book');
  assert.equal(server.calls,2);
});

// Bug: an exited stdio server stayed cached as a closed client.
test('an exited stdio MCP server is started again by the next call',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'server.mjs'),`
    import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
    import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
    const server=new McpServer({name:'fixture',version:'1'});
    server.registerTool('pid',{},()=>({content:[{type:'text',text:String(process.pid)}]}));
    server.registerTool('crash',{},()=>process.exit(1));
    await server.connect(new StdioServerTransport());
  `);
  const tools=createTools({tools:{stock:{mcp:'local'}},mcp:{servers:{local:{command:process.execPath,args:['server.mjs']}}}},root,t.signal);
  t.after(()=>tools.close());
  const first=await tools.call('stock.pid',{},{});
  await assert.rejects(tools.call('stock.crash',{},{}),{code:'disconnected'});
  assert.notEqual(await tools.call('stock.pid',{},{}),first);
});

// integration feature: errorCodes/tool_error
test('tool failures carry a stable code and tool name, never peer text',async t=>{
  const root=await workspace(t);
  await writeFile(join(root,'local.mjs'),'export function fail(){throw Error("private detail")}');
  const server=await mcp(t,server=>{
    server.registerTool('denied',{},()=>({isError:true,content:[{type:'text',text:'private detail'}]}));
    server.registerTool('image',{},()=>({content:'private detail'}));
  });
  const origin=await listen(t,(req,res)=>req.url==='/status'?res.writeHead(500).end('private detail'):res.end('private detail'));
  const tools=createTools({...remote(server,{denied:{},image:{}}),tools:{stock:{mcp:'api'},local:'./local.mjs',
    status:{http:origin+'/status'},garbled:{http:origin+'/text'}}},root,t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  for(const [name,code] of [['stock.denied','tool_error'],['local.fail','failed'],['status.run','tool_error'],
    ['garbled.run','invalid_output'],['stock.image','protocol_error']]) {
    const error=await tools.call(name,{},{}).then(()=>assert.fail(name),error=>error);
    assert.deepEqual([error.tool,error.code],[name,code]);
    assert.doesNotMatch(error.message,/private detail/);
  }
});

test('direct and hook calls pass one identifier to the tool and leave a receipt',async t=>{
  const root=await workspace(t), file=join(root,'shop.yaml'), seen=[];
  const origin=await listen(t,(req,res)=>{seen.push(req.headers['idempotency-key']);res.end('{"schemaVersion":1,"result":1}');});
  await writeFile(join(root,'shop.mjs'),`
    import {appendFileSync} from 'node:fs';
    export function note(_,{callId}){appendFileSync(new URL('ids',import.meta.url),callId+'\\n');}
    export function fail(){throw Error('private')}
  `);
  await writeFile(file,JSON.stringify({tools:{shop:'./shop.mjs',api:{http:origin}},
    hooks:{beforeRun:[{call:'shop.note'}]},
    scenarios:{demo:{steps:[{call:'shop.note'},{call:'api.run'},{call:'shop.fail'}]}}}));
  const out=join(root,'out');
  await assert.rejects(runJourney(file,{signal:t.signal,trustTools:true,directory:out}),/Tool shop\.fail failed/);
  const name=(await readdir(out)).find(entry=>entry.endsWith('.tools.ldjson'));
  const rows=(await readFile(join(out,name),'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(rows.map(row=>[row.tool,row.outcome,row.code,row.userId,row.hook?.event]),[
    ['shop.note','completed',undefined,undefined,'beforeRun'],['shop.note','completed',undefined,1,undefined],
    ['api.run','completed',undefined,1,undefined],['shop.fail','failed','failed',1,undefined]]);
  assert.equal(new Set(rows.map(row=>row.callId)).size,4);
  const ids=(await readFile(join(root,'ids'),'utf8')).trim().split('\n');
  assert.deepEqual(ids,[rows[0].callId,rows[1].callId]);
  assert.deepEqual(seen,[rows[2].callId]);
  assert.doesNotMatch(JSON.stringify(rows),/private/);
});

// Bug: the registry that drains a cancelled run had no tunnel bindings.
test('a cancelled run still reaches a tunneled MCP teardown tool',async t=>{
  const root=await workspace(t), file=join(root,'shop.yaml');
  const controller=new AbortController();
  const server=await mcp(t,(server,state)=>{
    server.registerTool('start',{},()=>{controller.abort();return {content:[]};});
    server.registerTool('release',{},()=>{state.calls++;return {content:[]};});
  });
  await writeFile(file,JSON.stringify({tools:{stock:{mcp:'api'}},mcp:{servers:{api:{tunnel:'stock',path:'/mcp'}}},
    hooks:{teardown:[{call:'stock.release'}]},
    scenarios:{demo:{hooks:{teardown:[{call:'stock.release'}]},steps:[{call:'stock.start'},{call:'stock.start'}]}}}));
  const out=join(root,'out');
  await assert.rejects(runJourney(file,{signal:controller.signal,trustTools:true,directory:out,tunnels:{stock:server.origin}}));
  assert.equal(server.calls,2);
  assert.deepEqual((await loadInspection(out)).runVerdict,{status:'interrupted',exit_code:1,reason:'interrupt'});
});

// Bug: the drain registry was chosen once per event, so a signal that aborted during hook k left hooks k+1.. on the dead one.
test('a signal that aborts during one teardown hook does not strand the next hook',async t=>{
  const root=await workspace(t), file=join(root,'shop.yaml');
  const controller=new AbortController();
  const server=await mcp(t,(server,state)=>{
    server.registerTool('start',{},()=>{controller.abort();return {content:[]};});
    server.registerTool('release',{},()=>{state.calls++;return {content:[]};});
  });
  await writeFile(file,JSON.stringify({tools:{stock:{mcp:'api'}},mcp:{servers:{api:{tunnel:'stock',path:'/mcp'}}},
    hooks:{teardown:[{call:'stock.start'},{call:'stock.release'}]},
    scenarios:{demo:{steps:[{call:'stock.release'}]}}}));
  await runJourney(file,{signal:controller.signal,trustTools:true,directory:join(root,'out'),tunnels:{stock:server.origin}}).catch(()=>{});
  assert.equal(server.calls,2);
});

// Bug: only scenario runs from configuration files saved their verdict.
test('native journey runs save their verdict for later inspection',async t=>{
  const root=await workspace(t), file=join(root,'shop.yaml');
  const origin=await listen(t,(req,res)=>res.writeHead(req.url==='/ok'?200:503).end('ok'));
  for(const [path,verdict] of [['/ok',{status:'completed',exit_code:0,reason:'completed'}],
    ['/fail',{status:'failed',exit_code:1,reason:'run_error'}]]) {
    await writeFile(file,JSON.stringify({scenarios:{demo:{steps:[{request:{url:origin+path,status:200}}]}},
      execution:[{scenario:'demo',executor:'http'}]}));
    const directory=join(root,path.slice(1));
    const run=runJourney(file,{signal:t.signal,directory});
    if(path==='/ok')await run;else await assert.rejects(run);
    assert.deepEqual((await loadInspection(directory)).runVerdict,verdict);
  }
});

test('an interrupted native journey run saves an interrupted verdict',async t=>{
  const root=await workspace(t), file=join(root,'shop.yaml');
  const controller=new AbortController();
  const origin=await listen(t,(req,res)=>{controller.abort();res.writeHead(200).end('ok');});
  await writeFile(file,JSON.stringify({scenarios:{demo:{steps:[{request:{url:origin+'/a',status:200}},{request:{url:origin+'/b',status:200}}]}},
    execution:[{scenario:'demo',executor:'http'}]}));
  const directory=join(root,'out');
  await runJourney(file,{signal:controller.signal,directory}).catch(()=>{});
  assert.deepEqual((await loadInspection(directory)).runVerdict,{status:'interrupted',exit_code:1,reason:'interrupt'});
});

test('the model receives descriptions and argument names of the granted tools',async t=>{
  const server=await mcp(t,server=>server.registerTool('find',
    {description:'peer prose',inputSchema:{sku:z.string().describe('peer prose'),limit:z.number().optional()}},
    ()=>({content:[{type:'text',text:'3 books'}]})));
  const sent=[];
  const origin=await listen(t,async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    const data=JSON.parse(JSON.parse(body).messages[1].content);
    sent.push(data);
    const reply=data.toolDetails&&!data.toolResults.length&&data.tools.length===1?
      {tool:{name:data.tools[0],args:{sku:'b1'}}}:{steps:[{click:{css:'#buy'}}]};
    res.setHeader('content-type','application/json');
    res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply)}}]}));
  });
  const project={tools:{stock:{mcp:'api',description:'Book stock',functions:{find:{ai:true}}},
    orders:{module:'orders.mjs',functions:{lookup:{ai:true,parameters:['orderId'],description:'Find one order'}}}},
    mcp:{servers:{api:{url:server.origin+'/mcp'}}}};
  const tools=createTools(project,process.cwd(),t.signal);
  t.after(()=>tools.close().catch(()=>{}));
  const provider=createProvider({provider:'local',model:'fixture',endpoint:origin+'/v1',signal:t.signal});
  await provider.compile('Check stock',tools.aiAccess(['stock.find'],{}));
  assert.deepEqual(sent[0].toolDetails,[{name:'stock.find',description:'Book stock',
    inputs:[{name:'sku',type:'string',required:true},{name:'limit',type:'number',required:false}]}]);
  assert.equal(sent[0].toolRequest,undefined);
  assert.deepEqual(sent[1].toolResults[0].result,'3 books');
  assert.doesNotMatch(JSON.stringify(sent),/peer prose/);
  assert.deepEqual(await tools.aiAccess(['orders.lookup'],{}).describe(),
    [{name:'orders.lookup',description:'Find one order',parameters:['orderId']}]);
  // A declaration that repeats a configured credential leaves only the name.
  assert.deepEqual(await tools.aiAccess(['orders.lookup'],{},['Find one order']).describe(),[{name:'orders.lookup'}]);
});

// feature: cliFlags/descriptions
test('the catalog shows declared descriptions and advertised output names',async t=>{
  const {execFile}=await import('node:child_process');
  const {promisify}=await import('node:util');
  const root=await workspace(t);
  const server=await mcp(t,server=>server.registerTool('find',
    {description:'peer prose',inputSchema:{sku:z.string()},outputSchema:{count:z.number()}},
    ()=>({structuredContent:{count:1},content:[]})));
  await writeFile(join(root,'miniperf.yaml'),JSON.stringify({scenarios:{demo:{steps:[{call:'stock.find'}]}},
    tools:{stock:{mcp:'api',description:'Book stock',functions:{find:{description:'Count one book'}}}},
    mcp:{servers:{api:{url:server.origin+'/mcp'}}}}));
  const {stdout}=await promisify(execFile)(process.execPath,[join(process.cwd(),'dist/cli.js'),
    'project','tools','--connect','stock','--trust-tools','--json','--descriptions'],{cwd:root,timeout:15000});
  const {tools:[stock],server:found}=JSON.parse(stdout);
  assert.equal(stock.description,'Book stock');
  assert.equal(stock.methods[0].description,'Count one book');
  assert.deepEqual(found.methods[0].outputs,[{name:'count',type:'number',required:true}]);
  assert.doesNotMatch(stdout,/peer prose/);
  const {inspectJourneyTools}=await import('../dist/index.js');
  assert.doesNotMatch(JSON.stringify(inspectJourneyTools(await readFile(join(root,'miniperf.yaml'),'utf8'))),/Book stock|Count one book/);
});
