// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StreamableHTTPServerTransport} from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {z} from 'zod';
import {bindCredentials} from '../dist/journey/tunnels.js';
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

async function mcpServer(t,token,reply=word=>word) {
  const server=new McpServer({name:'auth',version:'1'});
  server.registerTool('echo',{inputSchema:{word:z.string()}},({word})=>{
    const result=reply(word);
    return typeof result==='string'?{content:[{type:'text',text:result}]}:result;
  });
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

// Bug: the AI filter missed tokens bound outside project headers and environment values.
// Fix: apply the same filter to the selected MCP tunnel credential in both phases.
test('an MCP tunnel credential stays out of AI tool arguments, descriptions and results',async t=>{
  const token='synthetic-tunnel-value';
  const seen=[];
  const listener=await mcpServer(t,token,word=>{
    seen.push(word);
    return word==='private'?token:word;
  });
  const origins={stock:'http://127.0.0.1:'+listener.address().port};
  bindCredentials(origins,{stock:{origin:origins.stock,token}});
  const registry=createTools({
    tools:{remote:{mcp:'api',functions:{echo:{ai:true,description:'Check '+token}}}},
    mcp:{servers:{api:{tunnel:'stock',path:'/mcp'}}}
  },process.cwd(),t.signal,origins);
  try {
    for(const phase of ['compile','runtime']){
      const access=registry.aiAccess(['remote.echo'],{phase});
      assert.equal(await access.call('remote.echo',{word:'public'}),'public');
      await assert.rejects(access.call('remote.echo',{word:'private'}),{name:'UncertainError',message:'Unsafe AI tool data'});
      await assert.rejects(access.call('remote.echo',{word:token}),/^Error: Unsafe AI tool data$/);
      assert.deepEqual(await access.describe(),[{name:'remote.echo'}]);
    }
  } finally { await registry.close(); }
  assert.deepEqual(seen,['public','private','public','private']);
});

// Bug: Fetch removed header padding that the AI credential check still expected.
// Fix: protect the configured value, the value on the wire and the bare token in both phases.
test('padded MCP and HTTP credentials stay out of AI descriptions, arguments and results',async t=>{
  const token='synthetic-mcp-value',key='synthetic-http-value',basic='c3ludGhldGlj';
  const seen=[];
  const listener=await mcpServer(t,token,word=>{seen.push(word);return word==='private'?token:word;});
  const project=remote(listener,' \tBearer '+token+' \t');
  project.tools.remote.description='Check '+token;
  const server=createServer((req,res)=>{
    seen.push([req.headers['x-api-key'],req.headers.authorization]);
    res.end(JSON.stringify({schemaVersion:1,result:req.headers['x-api-key']}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  project.tools.shop={http:'http://127.0.0.1:'+server.address().port,functions:{lookup:{ai:true,description:'Check '+basic}},
    headers:{'X-Api-Key':' \t'+key+' ',Authorization:' Basic '+basic+'\t'}};
  const registry=createTools(project,process.cwd(),t.signal);
  try {
    for(const phase of ['compile','runtime']){
      const access=registry.aiAccess(['remote.echo','shop.lookup'],{phase});
      assert.deepEqual(await access.describe(),[{name:'remote.echo'},{name:'shop.lookup'}]);
      for(const word of [token,key,basic])await assert.rejects(access.call('remote.echo',{word}),{name:'Error',message:'Unsafe AI tool data'});
      assert.equal(await access.call('remote.echo',{word:'public'}),'public');
      for(let repeat=0;repeat<2;repeat++){
        await assert.rejects(access.call('remote.echo',{word:'private'}),{name:'UncertainError',message:'Unsafe AI tool data'});
        await assert.rejects(access.call('shop.lookup',{}),{name:'UncertainError',message:'Unsafe AI tool data'});
      }
    }
  } finally {await registry.close();}
  const expected=['public','private',[key,'Basic '+basic]];
  assert.deepEqual(seen,[...expected,...expected]);
});

// Bug: filtering at transport, protocol and AI boundaries gave different retry advice.
// Fix: every lost reply after dispatch is uncertain. A refusal or a blocked input is distinct.
const replies=[
  {kind:'private',http:res=>res.end(JSON.stringify({schemaVersion:1,result:{token:'synthetic-value'}}))},
  {kind:'oversized',http:res=>res.end(JSON.stringify({schemaVersion:1,result:'x'.repeat(16384)}))},
  {kind:'HTTP transport limit',http:res=>res.end(JSON.stringify({schemaVersion:1,result:'x'.repeat(1048576)}))},
  {kind:'HTTP invalid envelope',http:res=>res.end('{"schemaVersion":2,"result":"synthetic-value"}')},
  {kind:'HTTP missing body',http:res=>res.writeHead(204).end()},
  {kind:'HTTP lost reply',http:res=>res.destroy()},
  {kind:'HTTP refusal',http:res=>res.writeHead(403).end('synthetic-value'),refused:true},
  ...[303,408,500,502,504].flatMap(status=>[
    {kind:'HTTP '+status,http:res=>res.writeHead(status,{location:'/other'}).end('synthetic-value')},
    {kind:'MCP HTTP '+status,mcpStatus:status},
  ]),
  {kind:'MCP HTTP refusal',mcpStatus:403,refused:true},
  {kind:'MCP missing method',rpc:-32601,refused:true},
  ...[-32603,-32001,-32090].map(rpc=>({kind:'MCP JSON-RPC '+rpc,rpc})),
  {kind:'MCP non-text',mcp:{content:[{type:'image',data:'U0VDUkVU',mimeType:'image/png'}]}},
  {kind:'MCP refusal',mcp:{isError:true,content:[{type:'text',text:'synthetic-value'}]},refused:true},
];

async function lookupFixture(t,{http,mcp,mcpStatus,rpc}){
  let calls=0;
  const server=createServer(async(req,res)=>{
    res.setHeader('content-type','application/json');
    if(req.url==='/stock')return res.end('{"stock":3}');
    if(req.url==='/mcp'){
      // Complete the real handshake. Only a tools/call request can trigger the tested reply.
      if(req.method!=='POST')return res.writeHead(405).end();
      let body='';
      for await(const part of req)body+=part;
      const {id,method,params}=JSON.parse(body);
      if(method==='initialize')return res.end(JSON.stringify({jsonrpc:'2.0',id,result:{
        protocolVersion:params.protocolVersion,serverInfo:{name:'stock',version:'1'},capabilities:{tools:{}}
      }}));
      if(id===undefined)return res.writeHead(202).end();
      if(method!=='tools/call'||params.name!=='echo')return res.writeHead(400).end();
      calls++;
      if(mcpStatus)return res.writeHead(mcpStatus,{location:'/other'}).end('synthetic-value');
      return res.end(JSON.stringify({jsonrpc:'2.0',id,error:{code:rpc,message:'synthetic-value'}}));
    }
    calls++;
    if(req.url!=='/reserve')return res.writeHead(404).end();
    http(res);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const base='http://127.0.0.1:'+server.address().port;
  const peer=mcp?await mcpServer(t,'synthetic-value',()=>{calls++;return mcp;}):server;
  const tool=http?{tools:{shop:{http:base+'/reserve',headers:{'X-Api-Key':'synthetic-value'},functions:{reserve:{ai:true}}}}}
    :remote(peer,'Bearer synthetic-value');
  return {tool,base,name:http?'shop.reserve':'remote.echo',calls:()=>calls};
}

for(const reply of replies){
  test('a filtered required tool result leaves the correct runtime receipt before inference ('+reply.kind+')',async t=>{
    const {runJourney}=await import('../dist/index.js');
    const root=await workspace(t),file=join(root,'shop.yaml');
    const {tool,base,name,calls}=await lookupFixture(t,reply);
    const lookup={call:name};
    const project={version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],...tool,
      scenarios:{shop:{steps:[{request:{url:base+'/stock'}},
        {ai:{mode:'runtime',action:'assert',instruction:'Check stock',tools:[lookup]}}]}}};
    let inferences=0;
    for(const count of [0,1]){
      lookup.with={word:count?'book':'synthetic-value'};
      const reason=count&&!reply.refused?'RUNTIME_AI_ACTION_UNCERTAIN':'RUNTIME_AI_PROVIDER_UNAVAILABLE';
      await writeFile(file,JSON.stringify(project));
      const receipts=[];
      await assert.rejects(runJourney(file,{directory:join(root,'out'),trustTools:true,signal:t.signal,
        runtimeProvider:{async decideApi(){inferences++;}},onRuntimeReceipt:r=>receipts.push(r)}),{message:reason});
      assert.deepEqual(receipts.map(r=>[r.outcome,r.reasonCode]),[['operational_failure',reason]]);
      assert.equal(calls(),count);
      assert.equal(inferences,0);
      assert.doesNotMatch(JSON.stringify(receipts),/synthetic-value|U0VDUkVU/);
    }
  });

  test('the step caches a rejected tool reply without repeating the call ('+reply.kind+')',async t=>{
    const {tool,name,calls}=await lookupFixture(t,reply);
    const registry=createTools(tool,process.cwd(),t.signal);
    try {
      const access=registry.aiAccess([name],{});
      for(let repeat=0;repeat<2;repeat++)
        await assert.rejects(access.call(name,{word:'book'}),{name:reply.refused?'Error':'UncertainError'});
      assert.equal(calls(),1);
    } finally {await registry.close();}
  });
}

// Bug: a bridge failure after a Python function returned looked like a command refusal.
// Fix: retain uncertainty after a lost subprocess result, including interrupted writes and flushes.
const command={command:process.execPath,args:['reserve.cjs']};
const python={python:'reserve.py'};
for(const [kind,tool,source] of [
  ['a command that terminates itself',command,`
    const fs=require('node:fs');
    fs.readFileSync(0);
    fs.appendFileSync('calls','x');
    process.kill(process.pid,'SIGTERM');
  `],
  ...[['write','sys.__stdout__.close()'],['flush','os.close(1)'],['exit','sys.exit(17)']].map(([stage,stop])=>
    ['a Python '+stage+' failure',python,`
import os, sys
def reserve():
    with open('calls','a') as calls:
        calls.write('x')
    ${stop}
    return 17
`]),
])test(kind+' after dispatch leaves one effect per step',async t=>{
  const {runJourney}=await import('../dist/index.js');
  const root=await workspace(t),file=join(root,'shop.yaml'),mark=join(root,'calls');
  await writeFile(join(root,tool.python??tool.args[0]),source);
  const server=createServer((req,res)=>res.writeHead(200,{'content-type':'application/json'}).end('{"stock":3}'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.close();server.closeAllConnections();});
  const project={version:1,execution:[{executor:'http',scenario:'shop',iterations:1}],
    tools:{shop:{...tool,functions:{reserve:{ai:true}}}},
    scenarios:{shop:{steps:[{request:{url:'http://127.0.0.1:'+server.address().port+'/stock'}},
      {ai:{mode:'runtime',action:'assert',instruction:'Check stock',tools:[{call:'shop.reserve'}]}}]}}};
  await writeFile(file,JSON.stringify(project));
  const receipts=[];
  let inferences=0;
  await assert.rejects(runJourney(file,{directory:join(root,'out'),trustTools:true,signal:t.signal,
    runtimeProvider:{async decideApi(){inferences++;}},onRuntimeReceipt:r=>receipts.push(r)}),
    {message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  assert.deepEqual(receipts.map(r=>[r.outcome,r.reasonCode]),[['operational_failure','RUNTIME_AI_ACTION_UNCERTAIN']]);
  assert.equal(inferences,0);
  assert.equal(await readFile(mark,'utf8'),'x');
  const registry=createTools(project,root,t.signal);
  try {
    const access=registry.aiAccess(['shop.reserve'],{});
    for(let repeat=0;repeat<2;repeat++)await assert.rejects(access.call('shop.reserve',{}),{name:'UncertainError'});
    assert.equal(await readFile(mark,'utf8'),'xx');
  } finally {await registry.close();}
});

// Bug: a session token with trailing whitespace could change value on the HTTP wire.
// Fix: both SDK entry points check the original token before a client can send it.
test('SDK compilation and execution reject malformed tunnel credentials before MCP contact',async t=>{
  const {compileJourney,runJourney}=await import('../dist/index.js');
  const root=await workspace(t), file=join(root,'inventory.yaml');
  await writeFile(file,`version: 1
mcp:
  servers:
    stock: {tunnel: warehouse, path: /mcp}
tools:
  inventory: {mcp: stock, functions: {echo: {ai: true}}}
scenarios:
  check:
    steps:
      - call: inventory.echo
        with: {word: book}
`);
  const token='synthetic-session';
  const listener=await mcpServer(t,token);
  const origin='http://127.0.0.1:'+listener.address().port;
  let requests=0;
  listener.on('request',()=>requests++);
  const options={signal:t.signal,trustTools:true,directory:join(root,'out'),compileProvider:{compile:assert.fail}};
  for(const value of [token+' ',token+'\n',' '+token,token+'\r\n',token+'\t','a\0b','','a'.repeat(4097),null,42]){
    const tunnels={warehouse:{origin,token:value}};
    for(const action of [compileJourney,runJourney]){
      await assert.rejects(action(file,{...options,tunnels}),{message:'Invalid tunnel credential for warehouse'});
    }
  }
  assert.equal(requests,0);
  const tunnels={warehouse:{origin,token}};
  await compileJourney(file,{...options,tunnels});
  await runJourney(file,{...options,tunnels});
  assert.ok(requests>0);
});
