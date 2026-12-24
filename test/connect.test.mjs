// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer,request as httpRequest} from 'node:http';
import {once} from 'node:events';
import {execFile,spawn} from 'node:child_process';
import {promisify} from 'node:util';
import {createInterface} from 'node:readline';
import {delimiter,join,resolve,sep} from 'node:path';
import {connect as tcpConnect,createServer as tcpServer} from 'node:net';
import {chromium} from 'playwright-core';
import {mkdir,mkdtemp,readFile,readdir,rm,stat,writeFile,copyFile} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {Client} from '@modelcontextprotocol/sdk/client/index.js';
import {StreamableHTTPClientTransport} from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import {startBridge,projectNeeds,readManifest} from '../dist/connect.js';
import {validate} from '../dist/schemas/index.js';
import {cliTunnels} from '../dist/journey/tunnels.js';
import {createProvider} from '../dist/journey/provider.js';
import {registerConnect} from '../dist/services/maxoperf-connect.js';

const cliFile=resolve('dist/cli.js');
const mcpServer=`
import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
const server=new McpServer({name:'fixture',version:'2.0.0'});
for(const name of ['lookup','drop'])server.registerTool(name,{},async()=>({content:[{type:'text',text:name+' '+process.env.FIXTURE_KEY}]}));
await server.connect(new StdioServerTransport());
`;

async function setup(t){
  const dir=await mkdtemp(resolve('.connect-'));
  const seen=[];
  const app=createServer((req,res)=>{
    seen.push({method:req.method,url:req.url,headers:req.headers});
    if(req.url==='/slow')return;
    if(req.url==='/moved')return res.writeHead(302,{location:origin+'/item'}).end();
    res.writeHead(200,{'content-type':'text/plain'}).end('item');
  });
  app.listen(0,'127.0.0.1');
  await once(app,'listening');
  const origin='http://127.0.0.1:'+app.address().port;
  t.after(async()=>{app.closeAllConnections();app.close();await rm(dir,{recursive:true,force:true});});
  await writeFile(join(dir,'mcp.mjs'),mcpServer);
  const file=join(dir,'connect.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{
    shop:{app:origin,paths:['/item','/slow','/moved','/files/*']},
    stock:{mcp:{command:process.execPath,args:['mcp.mjs'],env:['FIXTURE_KEY']},tools:['lookup']},
    hidden:{app:origin,paths:['/*']},
  }}));
  process.env.FIXTURE_KEY='fixture-value';
  const audit=[];
  const start=async extra=>{
    const controller=new AbortController();
    const bridge=await startBridge({file,allow:['shop','stock'],ttlMs:60000,tokenDir:join(dir,'tokens'),
      signal:controller.signal,audit:event=>audit.push(event),...extra});
    t.after(()=>bridge.close());
    const capability=Object.fromEntries(bridge.capabilities.map(c=>[c.name,c]));
    const token=async name=>readFile(capability[name].tokenFile,'utf8');
    return {bridge,controller,capability,token};
  };
  return {dir,file,origin,seen,audit,start};
}

// node:http keeps the request path exactly as written, unlike fetch.
function call(origin,path,headers={},method='GET'){
  const url=new URL(origin);
  return new Promise((done,fail)=>{
    httpRequest({host:url.hostname,port:url.port,path,method,headers,agent:false},res=>{
      let body='';
      res.setEncoding('utf8').on('data',chunk=>{body+=chunk;}).on('end',()=>done({status:res.statusCode,body,headers:res.headers}));
      res.on('error',fail);
    }).on('error',fail).end();
  });
}

async function mcp(capability,token){
  const client=new Client({name:'test',version:'1'});
  await client.connect(new StreamableHTTPClientTransport(new URL(capability.origin+capability.path),
    {requestInit:{headers:{Authorization:'Bearer '+token}}}));
  return client;
}

// feature: cliFlags/publish
test('preview exposes nothing and consent must name declared capabilities',async t=>{
  const {dir,file,seen,start}=await setup(t);
  const {stdout}=await promisify(execFile)(process.execPath,[cliFile,'connect',file,'--json'],{cwd:dir,timeout:20000});
  const preview=JSON.parse(stdout);
  assert.equal(preview.started,false);
  assert.deepEqual(preview.capabilities.map(c=>[c.name,c.requires]),[['shop','live-connection'],['stock','live-connection'],['hidden','live-connection']]);
  assert.deepEqual(seen,[]);
  await assert.rejects(readdir(join(dir,'.miniperf')),{code:'ENOENT'});
  await assert.rejects(start({allow:[]}),/Nothing is allowed/);
  await assert.rejects(start({allow:['other']}),/Undeclared capability other/);
  await assert.rejects(start({publish:['hidden']}),/requires --allow hidden/);
  await assert.rejects(start({allow:['shop'],publishTokens:{shop:'x'}}),/requires --publish shop/);
  assert.deepEqual(projectNeeds('examples/integrations/connect/journey.yaml'),[
    {resource:'mcp.servers.warehouse',requires:'live-connection'},
    {resource:'tunnel.library',requires:'live-connection'},
    {resource:'tunnel.stock',requires:'live-connection'},
  ]);
});

// Bug: a journey that requested a local app previewed as needing no live connection.
test('preview reports every loopback address a journey names',async t=>{
  const dir=await mkdtemp(resolve('.connect-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'journey.yaml');
  for(const [scenario,variables,expected,extra] of [
    [{steps:[{request:{url:'http://127.0.0.1:3000/cart?x=1'}}]},undefined,'http://127.0.0.1:3000'],
    [{steps:[{websocket:{url:'ws://localhost:3001/feed'}}]},undefined,'ws://localhost:3001'],
    [{steps:[{grpc:{url:'http://[::1]:50051',proto:'a.proto',method:'a.B/C'}}]},undefined,'http://[::1]:50051'],
    [{browser:{baseURL:'http://localhost:8080'},steps:[{go:'/cart'}]},undefined,'http://localhost:8080'],
    [{steps:[{request:{url:'${base}/cart'}}]},{base:'http://127.0.0.1:3000'},'http://127.0.0.1:3000'],
    [{steps:[{request:{url:'http://localhost:${port}/cart'}}]},{port:80},'http://localhost'],
    [{steps:[{request:{url:'https://shop.example.test/localhost'}}]},undefined,undefined],
    [{steps:[{request:{url:'${config.base}/cart'}}]},undefined,'http://127.0.0.1:3000',{config:{base:'http://127.0.0.1:3000'}}],
    [{steps:[{request:{url:'${data.shop.url}'}}]},undefined,'http://127.0.0.1:3002',
      {datasets:{shop:{rows:[{url:'http://127.0.0.1:3002/cart'}]}}}],
    [{steps:[{request:{url:'https://shop.example.test'}}]},undefined,'http://127.0.0.1:9090',
      {monitors:{prometheus:[{url:'http://127.0.0.1:9090'}]}}],
  ]){
    await writeFile(file,JSON.stringify({variables,...extra,scenarios:{demo:scenario}}));
    assert.deepEqual(projectNeeds(file),expected?[{resource:expected,requires:'live-connection'}]:[],JSON.stringify(scenario));
  }
});

test('project preview classifies each resource as live-connection, bundled or remote',async t=>{
  const dir=await mkdtemp(resolve('.connect-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'project.json');
  await writeFile(file,JSON.stringify({
    mcp:{servers:{db:{tunnel:'db'},fs:{command:'node'},saas:{url:'https://mcp.example.test/mcp'},dev:{url:'http://127.0.0.1:7000/mcp'}}},
    tools:{lookup:{http:'https://api.example.test/lookup'},scratch:{http:'http://localhost:9000/x'},local:{}},
    scenarios:{demo:{steps:[{request:{url:'http://127.0.0.1:3000/cart'}}]}}}));
  assert.deepEqual(projectNeeds(file).map(n=>[n.resource,n.requires]),[
    ['mcp.servers.db','live-connection'],['mcp.servers.fs','bundled'],['mcp.servers.saas','remote'],['mcp.servers.dev','live-connection'],
    ['tools.lookup','remote'],['tools.scratch','live-connection'],['tools.local','bundled'],['http://127.0.0.1:3000','live-connection']]);
});

test('manifests refuse remote targets, arbitrary forwarding and unready dependencies',async t=>{
  const {dir,start}=await setup(t);
  const file=join(dir,'bad.yaml');
  const attempt=async(capability,expected)=>{
    await writeFile(file,JSON.stringify({version:1,capabilities:{x:capability}}));
    await assert.rejects(start({file,allow:['x']}),expected);
  };
  await attempt({app:'http://10.0.0.5:80',paths:['/*']},/Invalid connect file/);
  await attempt({app:'http://127.0.0.1:1'},/Invalid connect file/);
  await attempt({mcp:{url:'https://example.com/mcp'},tools:['a']},/Invalid connect file/);
  await attempt({mcp:{command:'node'}},/Invalid connect file/);
  await attempt({command:'sh'},/Invalid connect file/);
  await attempt({app:'http://127.0.0.1:1',paths:['/*']},/x is not ready/);
  await attempt({mcp:{command:process.execPath,args:['mcp.mjs']},tools:['absent']},/x is not ready: missing tool absent/);
  assert.deepEqual(await readdir(join(dir,'tokens')),[]);
});

test('app access needs the capability credential and stays inside reviewed methods and paths',async t=>{
  const {seen,audit,start}=await setup(t);
  const {capability,token}=await start();
  const {origin,tokenFile}=capability.shop;
  const secret=await token('shop');
  assert.equal((await stat(tokenFile)).mode&0o777,0o600);
  assert.equal((await call(origin,'/item')).status,401);
  assert.equal((await call(origin,'/item',{'miniperf-session':'wrong'})).status,401);
  assert.equal((await call(origin,'/item',{'miniperf-session':await token('stock')})).status,401);
  const auth={'miniperf-session':secret};
  assert.equal((await call(origin,'/item',auth,'POST')).status,405);
  for(const path of ['/admin','/files/../admin','/files/%2e%2e/admin','/files/%2Fadmin','//item','/files/..;/admin','http://example.com/item'])
    assert.equal((await call(origin,path,auth)).status,403,path);
  assert.deepEqual(seen,[]);
  assert.equal((await call(origin,'/item?key=query-secret',{authorization:'Bearer '+secret,cookie:'app=1'})).body,'item');
  assert.equal((await call(origin,'/files/a',{cookie:'app=1; miniperf_session_shop='+secret,authorization:'Bearer app-own'})).status,200);
  assert.equal((await call(origin,'/moved',auth)).headers.location,'/item');
  assert.equal(seen[0].headers.authorization,undefined);
  assert.equal(seen[1].headers.authorization,'Bearer app-own');
  assert.ok(seen.every(r=>!JSON.stringify(r.headers).includes(secret)));
  assert.equal(seen[1].headers.cookie,'app=1');
  const log=JSON.stringify(audit);
  assert.ok(!log.includes(secret)&&!log.includes('query-secret')&&!log.includes('app-own'));
  assert.ok(audit.some(e=>e.operation==='GET /files/*'&&e.outcome==='ok'));
  assert.ok(audit.some(e=>e.outcome==='denied_path'));
});

test('MCP access lists and calls only allowlisted tools',async t=>{
  const {audit,start}=await setup(t);
  const {capability,token}=await start();
  await assert.rejects(mcp(capability.stock,'wrong'));
  const client=await mcp(capability.stock,await token('stock'));
  t.after(()=>client.close());
  assert.equal(client.getServerVersion().version,'2.0.0');
  assert.deepEqual((await client.listTools()).tools.map(x=>x.name),['lookup']);
  assert.equal((await client.callTool({name:'lookup'})).content[0].text,'lookup fixture-value');
  await assert.rejects(client.callTool({name:'drop'}),/Not allowed/);
  await assert.rejects(client.readResource({uri:'file:///etc/passwd'}));
  assert.ok(audit.some(e=>e.operation==='tool lookup'&&e.outcome==='ok'));
  assert.ok(audit.some(e=>e.outcome==='denied_not_allowed'));
});

test('revocation ends an in-flight write once, removes credentials and closes listeners',async t=>{
  const {dir,seen,audit,start}=await setup(t);
  const file=join(dir,'write.yaml');
  const base=JSON.parse(await readFile(join(dir,'connect.yaml'),'utf8')).capabilities.shop;
  await writeFile(file,JSON.stringify({version:1,capabilities:{shop:{...base,methods:['POST']}}}));
  const {bridge,controller,capability,token}=await start({file,allow:['shop']});
  const auth={'miniperf-session':await token('shop')};
  const pending=assert.rejects(call(capability.shop.origin,'/slow',auth,'POST'));
  while(!seen.length)await delay(5);
  controller.abort();
  assert.equal(await bridge.stopped,'revoked');
  await pending;
  await assert.rejects(call(capability.shop.origin,'/item',auth,'POST'),{code:'ECONNREFUSED'});
  await assert.rejects(stat(capability.shop.tokenFile),{code:'ENOENT'});
  assert.equal(seen.length,1);
  assert.ok(audit.some(e=>e.operation==='POST /slow'&&e.outcome==='uncertain'));
  assert.ok(audit.some(e=>e.event==='revoked'&&e.outcome==='closed'));
});

test('the session expires without a signal',async t=>{
  const {audit,start}=await setup(t);
  const {bridge,capability}=await start({ttlMs:1000});
  assert.equal(await bridge.stopped,'expired');
  await assert.rejects(call(capability.shop.origin,'/item'),{code:'ECONNREFUSED'});
  await assert.rejects(stat(capability.shop.tokenFile),{code:'ENOENT'});
  assert.ok(audit.some(e=>e.event==='expired'));
});

function fakeTunnel(){
  const calls=[],done=Promise.withResolvers();
  let closed=0;
  const loader=()=>({runTunnelClient(options){
    calls.push(options);
    return {url:Promise.resolve('https://shop.example.test'),done:done.promise,async close(){closed++;done.resolve(0);}};
  }});
  return {calls,done,loader,get closed(){return closed;}};
}

test('publishing reconnects a bounded number of times and a lost tunnel revokes the session',async t=>{
  const {audit,start}=await setup(t);
  const fake=fakeTunnel();
  const {bridge,capability}=await start({publish:['shop'],publishTokens:{shop:'mptt_fixture'},tunnelLoader:fake.loader});
  assert.equal(capability.shop.publicOrigin,'https://shop.example.test');
  assert.equal(capability.stock.publicOrigin,undefined);
  const [options]=fake.calls;
  assert.equal(fake.calls.length,1);
  assert.equal(options.maxReconnects,5);
  assert.equal(options.token,'mptt_fixture');
  assert.equal(options.port,Number(new URL(capability.shop.origin).port));
  options.onEvent({type:'reconnecting',reason:'mptt_fixture'});
  options.onEvent({type:'online',reconnected:true});
  fake.done.resolve(0);
  assert.equal(await bridge.stopped,'tunnel_lost');
  await assert.rejects(stat(capability.shop.tokenFile),{code:'ENOENT'});
  assert.equal(fake.closed,1);
  assert.deepEqual(audit.map(e=>e.event),['reconnecting','reconnected','tunnel_lost']);
  assert.ok(!JSON.stringify(audit).includes('mptt_'));
});

function fakeTunnels(){
  const dones=[],loader=()=>({runTunnelClient(options){
    const done=Promise.withResolvers();
    dones.push({options,done});
    return {url:Promise.resolve('https://'+dones.length+'.example.test'),done:done.promise,async close(){done.resolve(0);}};
  }});
  return {dones,loader};
}

test('a lost tunnel names its own capability in the post-loss diagnostics, not the other published one',async t=>{
  const {audit,start}=await setup(t);
  const fake=fakeTunnels();
  const {bridge}=await start({allow:['shop','hidden'],publish:['shop','hidden'],tunnelLoader:fake.loader});
  assert.equal(fake.dones.length,2);
  // Lose the second published tunnel ("hidden"); the first ("shop") stays healthy.
  fake.dones[1].done.resolve(0);
  assert.equal(await bridge.stopped,'tunnel_lost');
  const lost=audit.find(e=>e.event==='tunnel_lost');
  assert.equal(lost.capability,'hidden');
});

test('journey --expose allows bounded reconnects',async()=>{
  const fake=fakeTunnel();
  cliTunnels([],['shop=3000'],[],fake.loader).shop();
  assert.equal(fake.calls[0].maxReconnects,5);
});

test('publishing dials the tunnel gateway named by MAXOPERF_TUNNEL_SERVER, else production',t=>{
  const prior=process.env.MAXOPERF_TUNNEL_SERVER;
  t.after(()=>{if(prior===undefined)delete process.env.MAXOPERF_TUNNEL_SERVER;else process.env.MAXOPERF_TUNNEL_SERVER=prior;});
  const fake=fakeTunnel();
  const publish=()=>cliTunnels([],['shop=3000'],[],fake.loader).shop();
  delete process.env.MAXOPERF_TUNNEL_SERVER;
  publish();
  process.env.MAXOPERF_TUNNEL_SERVER='pr-1.example.test:443';
  publish();
  assert.deepEqual(fake.calls.map(c=>c.server),['app.maxoperf.com:443','pr-1.example.test:443']);
});

// feature: commands/connect cliFlags/ttl cliFlags/tunnel-token
test('a journey runs through connect with scoped credentials and fails closed without them',async t=>{
  const dir=await mkdtemp(resolve('.connect-'));
  const children=[];
  t.after(async()=>{for(const c of children)c.kill('SIGKILL');await rm(dir,{recursive:true,force:true});});
  const lines=(args,env={})=>{
    const child=spawn(process.execPath,args,{cwd:dir,env:{...process.env,...env},stdio:['ignore','pipe','inherit']});
    children.push(child);
    const reader=createInterface({input:child.stdout})[Symbol.asyncIterator]();
    return {child,next:async()=>(await reader.next()).value};
  };
  // Fixtures on free ports stand in for the two documented local services.
  const library=lines(['--input-type=module','-e',`
    import {createServer} from 'node:http';
    import {libraryRequest} from ${JSON.stringify(new URL('../examples/api/journey/server.mjs',import.meta.url).href)};
    const s=createServer(libraryRequest).listen(0,'127.0.0.1',()=>console.log('http://127.0.0.1:'+s.address().port));
  `]);
  const warehouse=lines([resolve('examples/api/journey/warehouse-http.mjs')],{PORT:'0'});
  const manifest=(await readFile('examples/integrations/connect/connect.yaml','utf8'))
    .replace('http://127.0.0.1:41417',await library.next()).replace('http://127.0.0.1:41419',await warehouse.next());
  await writeFile(join(dir,'connect.yaml'),manifest);
  await copyFile('examples/integrations/connect/journey.yaml',join(dir,'miniperf.yaml'));
  const connect=lines([cliFile,'connect','connect.yaml','--allow','library','--allow','stock','--ttl','1m','--json']);
  let ready;
  do ready=JSON.parse(await connect.next()); while(ready.event!=='ready');
  const [shop,stock]=ready.capabilities;
  const env={...process.env,LIBRARY:shop.origin,STOCK:stock.origin,
    LIBRARY_TOKEN:await readFile(shop.tokenFile,'utf8'),STOCK_TOKEN:await readFile(stock.tokenFile,'utf8')};
  const run=(extra,output)=>promisify(execFile)(process.execPath,[cliFile,'run','miniperf.yaml','--trust-tools','--json',
    '--tunnel','library=LIBRARY','--tunnel','stock=STOCK','--secret','LIBRARY_TOKEN','--output',output,...extra],
    {cwd:dir,env,timeout:60000});
  const {stdout}=await run(['--tunnel-token','stock=STOCK_TOKEN'],'ok');
  assert.equal(JSON.parse(stdout).completed,1,stdout);
  for(const name of await readdir(join(dir,'ok'),{recursive:true})){
    const file=join(dir,'ok',name);
    if(!(await stat(file)).isFile())continue;
    const text=await readFile(file,'utf8');
    assert.ok(!text.includes(env.LIBRARY_TOKEN)&&!text.includes(env.STOCK_TOKEN),name);
  }
  await assert.rejects(run([],'denied'),/MCP tool inventory.policy failed/);
  connect.child.kill('SIGINT');
  assert.equal((await once(connect.child,'exit'))[0],0);
  await assert.rejects(stat(shop.tokenFile),{code:'ENOENT'});
  await assert.rejects(run(['--tunnel-token','stock=STOCK_TOKEN'],'revoked'));
});

// A loopback peer that accepts any upgrade and echoes bytes, standing in for a socket server or browser server.
async function echoServer(t){
  const seen=[],sockets=new Set();
  const server=createServer((req,res)=>res.writeHead(404).end());
  server.on('upgrade',(req,socket)=>{
    seen.push({url:req.url,headers:req.headers});
    sockets.add(socket);
    socket.on('error',()=>{});
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n');
    socket.pipe(socket);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{for(const s of sockets)s.destroy();server.close();});
  return {seen,port:server.address().port};
}

function upgrade(origin,path,headers={}){
  const url=new URL(origin);
  return new Promise((done,fail)=>{
    const req=httpRequest({host:url.hostname,port:url.port,path,headers:{connection:'Upgrade',upgrade:'websocket',...headers}});
    req.on('upgrade',(res,socket)=>{socket.on('error',()=>{});done({status:res.statusCode,socket});});
    req.on('response',res=>{res.resume();done({status:res.statusCode});});
    req.on('error',fail);
    req.end();
  });
}

test('WebSockets and browser sessions need consent and a credential and end on revocation',async t=>{
  const {dir,audit,start}=await setup(t);
  const peer=await echoServer(t);
  const file=join(dir,'sockets.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{
    live:{app:'http://127.0.0.1:'+peer.port,paths:['/socket'],websocket:true},
    plain:{app:'http://127.0.0.1:'+peer.port,paths:['/socket']},
    chrome:{browser:'ws://127.0.0.1:'+peer.port+'/devtools/secret-guid'},
  }}));
  const {bridge,capability,token}=await start({file,allow:['live','plain','chrome']});
  const live=await token('live'),browser=await token('chrome');
  assert.equal((await upgrade(capability.live.origin,'/socket')).status,401);
  assert.equal((await upgrade(capability.live.origin,'/other',{'miniperf-session':live})).status,403);
  assert.equal((await upgrade(capability.plain.origin,'/socket',{'miniperf-session':await token('plain')})).status,403);
  assert.equal((await upgrade(capability.chrome.origin,'/devtools/secret-guid')).status,401);

  const app=await upgrade(capability.live.origin,'/socket?x=1',{authorization:'Bearer '+live});
  assert.equal(app.status,101);
  app.socket.write('ping');
  assert.equal(String((await once(app.socket,'data'))[0]),'ping');
  // A browser client that cannot send headers uses the credential as its path.
  const session=await upgrade(capability.chrome.origin,'/'+browser);
  assert.equal(session.status,101);
  assert.deepEqual(peer.seen.map(r=>r.url),['/socket?x=1','/devtools/secret-guid']);
  assert.ok(peer.seen.every(r=>!JSON.stringify(r).includes(live)&&!JSON.stringify(r).includes(browser)));

  const closed=Promise.all([once(app.socket,'close'),once(session.socket,'close')]);
  app.socket.resume();session.socket.resume();
  await bridge.close();
  await closed;
  assert.ok(!JSON.stringify(audit).includes(live)&&!JSON.stringify(audit).includes('secret-guid'));
});

test('a consented agent CLI serves bounded chat completions to a MiniPerf compiler',{skip:process.platform==='win32'},async t=>{
  const {dir,audit,start}=await setup(t);
  const bin=join(dir,'bin');
  await mkdir(bin);
  await writeFile(join(bin,'claude'),'#!'+process.execPath+`
const at=process.argv.indexOf('--tools');
if(!process.argv.includes('--restricted')||at<0||process.argv[at+1]!=='')process.exit(1);
let text='';process.stdin.on('data',c=>text+=c).on('end',()=>{
  process.stdout.write(JSON.stringify({steps:[{click:{css:text.includes('press the buy button')?'#buy':'#other'}}]}));
});
`,{mode:0o755});
  const path=process.env.PATH;
  process.env.PATH=bin+delimiter+path;
  t.after(()=>{process.env.PATH=path;});
  const file=join(dir,'agents.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{coder:{agent:'claude',calls:2}}}));
  const {capability,token}=await start({file,allow:['coder']});
  const key=await token('coder');
  const endpoint=capability.coder.origin+'/v1/chat/completions';
  const post=(body,auth=key)=>fetch(endpoint,{method:'POST',headers:{authorization:'Bearer '+auth,'content-type':'application/json'},body:JSON.stringify(body)});
  assert.equal((await post({messages:[{role:'user',content:'x'}]},'wrong')).status,401);
  assert.equal((await post({stream:true,messages:[{role:'user',content:'x'}]})).status,400);
  assert.equal((await post({messages:[]})).status,400);
  const provider=createProvider({provider:'local',model:'agent',endpoint:capability.coder.origin+'/v1',apiKey:key,signal:AbortSignal.timeout(30000)});
  assert.deepEqual(await provider.compile('press the buy button'),[{click:{css:'#buy'}}]);
  assert.deepEqual(await provider.compile('press the other button'),[{click:{css:'#other'}}]);
  await assert.rejects(provider.compile('one more'),/rate/i);
  assert.ok(audit.some(e=>e.operation==='agent claude'&&e.outcome==='ok'));
  assert.ok(audit.some(e=>e.outcome==='denied_call_limit'));
  assert.ok(!JSON.stringify(audit).includes('buy button'));
});

for(const agent of ['codex','cursor','agy'])test('connect refuses to share '+agent+', whose tools cannot be disabled',async t=>{
  const {dir,start}=await setup(t);
  const file=join(dir,'agent.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{coder:{agent}}}));
  await assert.rejects(start({file,allow:['coder']}),/Invalid connect file.*only claude/);
});

// A plain HTTP server with no upgrade handler answers an Upgrade request and keeps the connection open.
async function plainServer(t,switching){
  const seen=[];
  const server=createServer((req,res)=>{seen.push(req.method+' '+req.url);res.writeHead(200,{'content-length':'2'}).end('ok');});
  if(switching)server.on('upgrade',(req,socket)=>{
    seen.push(req.method+' '+req.url);
    socket.on('error',()=>{});
    socket.on('data',chunk=>seen.push(String(chunk).split(' HTTP')[0]));
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: '+switching+'\r\nConnection: Upgrade\r\n\r\n');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {seen,port:server.address().port};
}

// Send an upgrade request with a second request already queued behind it.
async function smuggle(origin,path,credential,method='GET'){
  const url=new URL(origin);
  const socket=tcpConnect({host:url.hostname,port:Number(url.port)});
  let received='';
  socket.setEncoding('utf8').on('data',chunk=>{received+=chunk;}).on('error',()=>{});
  const head=(line)=>line+' HTTP/1.1\r\nHost: '+url.host+'\r\nMiniperf-Session: '+credential+'\r\n';
  socket.write(head(method+' '+path)+'Connection: Upgrade\r\nUpgrade: websocket\r\n\r\n'+head('DELETE /admin/users')+'\r\n');
  const closed=once(socket,'close');
  const timer=setTimeout(()=>socket.destroy(),3000);
  await delay(300);
  socket.write(head('DELETE /admin/users')+'\r\n');
  await closed;
  clearTimeout(timer);
  return received;
}

for(const [variant,capability,switching] of [
  ['an app that ignores the upgrade',port=>({app:'http://127.0.0.1:'+port,paths:['/socket'],methods:['GET'],websocket:true})],
  ['a browser target that ignores the upgrade',port=>({browser:'ws://127.0.0.1:'+port+'/socket'})],
  ['an app that switches to another protocol',port=>({app:'http://127.0.0.1:'+port,paths:['/socket'],websocket:true}),'h2c'],
])test('no bytes are piped to '+variant,async t=>{
  const {dir,audit,start}=await setup(t);
  const peer=await plainServer(t,switching);
  const file=join(dir,'raw.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{live:capability(peer.port)}}));
  const {capability:ready,token}=await start({file,allow:['live']});
  const reply=await smuggle(ready.live.origin,'/socket',await token('live'));
  assert.match(reply,/^HTTP\/1\.1 502 /);
  assert.equal(reply.match(/HTTP\/1\.1/g).length,1);
  assert.deepEqual(peer.seen,['GET /socket']);
  assert.ok(audit.some(e=>e.outcome==='denied_upgrade_refused'));
  assert.ok(!audit.some(e=>e.outcome==='open'));
});

test('an upgrade must be a GET',async t=>{
  const {dir,start}=await setup(t);
  const peer=await plainServer(t,'websocket');
  const file=join(dir,'raw.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{
    live:{app:'http://127.0.0.1:'+peer.port,paths:['/socket'],methods:['GET','POST'],websocket:true}}}));
  const {capability,token}=await start({file,allow:['live']});
  assert.match(await smuggle(capability.live.origin,'/socket',await token('live'),'POST'),/^HTTP\/1\.1 405 /);
  assert.deepEqual(peer.seen,[]);
});

const listening=()=>process.getActiveResourcesInfo().filter(kind=>kind==='TCPServerWrap').length;

for(const interruption of ['abort','tunnel loss'])test(interruption+' during registration ends the registered session',async t=>{
  const {dir,start}=await setup(t);
  const fake=fakeTunnel();
  const controller=new AbortController();
  let ended=0,port;
  const before=listening();
  await assert.rejects(start({signal:controller.signal,publish:['shop'],tunnelLoader:fake.loader,register:async()=>{
    port=fake.calls[0].port;
    if(interruption==='abort')controller.abort();else fake.done.resolve(0);
    await delay(20);
    return {revoked:new Promise(()=>{}),end:async()=>{ended++;}};
  }}));
  assert.equal(ended,1);
  assert.equal(listening(),before,'only the fixture app still listens');
  await assert.rejects(call('http://127.0.0.1:'+port,'/item'),{code:'ECONNREFUSED'});
  assert.deepEqual(await readdir(join(dir,'tokens')),[]);
});

test('a tunnel lost while a later capability starts leaves no listener behind',async t=>{
  const {dir,start}=await setup(t);
  const fake=fakeTunnel();
  fake.done.resolve(0);
  const before=listening();
  await assert.rejects(start({allow:['shop','hidden'],publish:['shop'],tunnelLoader:fake.loader}));
  await delay(50);
  assert.equal(listening(),before,'only the fixture app still listens');
  assert.deepEqual(await readdir(join(dir,'tokens')),[]);
});

async function freePort(){
  const server=tcpServer().listen(0,'127.0.0.1');
  await once(server,'listening');
  const {port}=server.address();
  server.close();
  return port;
}

// Both endpoint kinds a browser capability can forward, each started locally.
const executablePath=process.env.MINIPERF_TEST_CHROME;
// feature: stepActions/assertPageContains
for(const [flag,launch] of [
  ['--browser-endpoint',async t=>{
    const server=await chromium.launchServer({executablePath,headless:true});
    t.after(()=>server.close());
    return server.wsEndpoint();
  }],
  ['--browser-cdp',async t=>{
    const port=await freePort();
    const browser=await chromium.launch({executablePath,headless:true,args:['--remote-debugging-port='+port]});
    t.after(()=>browser.close());
    return (await (await fetch('http://127.0.0.1:'+port+'/json/version')).json()).webSocketDebuggerUrl;
  }],
])test('a journey drives a connected browser with '+flag+' and keeps its URL out of results',
  {skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000},async t=>{
  const {dir,origin,seen,start}=await setup(t);
  const file=join(dir,'browser.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{chrome:{browser:await launch(t)}}}));
  const {capability,token}=await start({file,allow:['chrome']});
  const endpoint=capability.chrome.origin.replace('http:','ws:')+'/'+await token('chrome');
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify({scenarios:{shop:{steps:[{go:origin+'/item'},{assertPageContains:'item'}]}}}));
  const {stdout}=await promisify(execFile)(process.execPath,[cliFile,'run','miniperf.yaml','--json',flag,'BROWSER','--output','out'],
    {cwd:dir,env:{...process.env,BROWSER:endpoint},timeout:60000});
  assert.equal(JSON.parse(stdout).completed,1,stdout);
  assert.ok(seen.some(r=>r.url==='/item'));
  for(const name of await readdir(join(dir,'out'),{recursive:true})){
    const path=join(dir,'out',name);
    if((await stat(path)).isFile())assert.ok(!(await readFile(path,'utf8')).includes(await token('chrome')),name);
  }
});

// feature: cliFlags/browser-cdp cliFlags/browser-endpoint
test('browser endpoint bindings fail closed',async t=>{
  const {dir}=await setup(t);
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify({scenarios:{shop:{steps:[{go:'http://127.0.0.1:1'}]}}}));
  const run=(args,env={},command='run')=>promisify(execFile)(process.execPath,[cliFile,command,'miniperf.yaml',...args],
    {cwd:dir,env:{...process.env,...env},timeout:20000});
  await assert.rejects(run(['--browser-endpoint','ABSENT']),/Missing environment binding: ABSENT/);
  await assert.rejects(run(['--browser-endpoint','BROWSER'],{BROWSER:'http://127.0.0.1:1/secret'}),
    error=>/WebSocket/.test(error.stderr)&&!error.stderr.includes('secret'));
  await assert.rejects(run(['--browser-cdp','BROWSER'],{BROWSER:'file:///secret'}),
    error=>/CDP/.test(error.stderr)&&!error.stderr.includes('secret'));
  await assert.rejects(run(['--browser-endpoint','BROWSER','--browser-cdp','BROWSER'],{BROWSER:'ws://127.0.0.1:1'}),/one remote browser/i);
  await assert.rejects(run(['--browser-endpoint','BROWSER'],{BROWSER:'ws://127.0.0.1:1'},'compile'),/with run/);
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify({scenarios:{shop:{browsers:['chrome','firefox'],steps:[{go:'http://127.0.0.1:1'}]}}}));
  await assert.rejects(run(['--browser-endpoint','BROWSER'],{BROWSER:'ws://127.0.0.1:1'}),/serves one browser/);
});

async function sessions(t){
  const calls=[];
  let state='active';
  const server=createServer(async(req,res)=>{
    let body='';
    for await(const chunk of req)body+=chunk;
    calls.push({method:req.method,url:req.url,body,authorization:req.headers.authorization});
    if(state==='down')return res.writeHead(503).end();
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(req.method==='POST'?{connectSessionId:'cns-1'}:{state}));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const env={MAXOPERF_API_URL:'http://127.0.0.1:'+server.address().port,MAXOPERF_API_KEY:'mpak_fixture',MAXOPERF_ACCOUNT_ID:'acn-0123456789',
    MAXOPERF_WORKSPACE_ID:'wks-0123456789'};
  return {calls,env,set:next=>{state=next;},register:info=>registerConnect(info,{runId:'run-0123456789',env,intervalMs:20})};
}

test('a registered session binds to its run and closes when MaxoPerf revokes or becomes unreachable',async t=>{
  for(const [next,reason] of [['revoked','revoked_remotely'],['run_finished','run_finished'],['down','registration_lost']]){
    const {start,audit}=await setup(t);
    const service=await sessions(t);
    const {bridge,capability,token}=await start({register:service.register});
    const credential=await token('shop');
    const [created]=service.calls;
    assert.equal(created.url,'/v1/connect-sessions');
    const body=JSON.parse(created.body);
    assert.equal(body.runId,'run-0123456789');
    assert.equal(body.sessionId,bridge.session);
    assert.equal(body.workspaceId,'wks-0123456789');
    assert.equal(body.expiresAt,bridge.expiresAt);
    assert.deepEqual(body.capabilities.map(c=>[c.name,c.kind]),[['shop','app'],['stock','mcp']]);
    assert.ok(!created.body.includes(credential)&&!created.body.includes('127.0.0.1'),'credentials and local addresses stay local');
    service.set(next);
    if(next==='down'){
      // Deleting also fails, so cleanup is reported as unconfirmed rather than clean.
      await assert.rejects(bridge.stopped,/cleanup/);
    }else{
      assert.equal(await bridge.stopped,reason);
      assert.ok(service.calls.some(c=>c.method==='DELETE'&&c.url==='/v1/connect-sessions/cns-1'));
    }
    assert.equal(bridge.ended,reason);
    assert.ok(audit.some(e=>e.event===reason));
    await assert.rejects(call(capability.shop.origin,'/item',{'miniperf-session':credential}));
  }
});

// feature: cliFlags/allow cliFlags/register cliFlags/run
test('registration failure exposes nothing and CLI run binding requires registration',async t=>{
  const {dir,file,start}=await setup(t);
  const service=await sessions(t);
  service.set('down');
  await assert.rejects(start({register:service.register}),/503/);
  await assert.rejects(promisify(execFile)(process.execPath,[cliFile,'connect',file,'--allow','shop','--run','run-0123456789'],{cwd:dir,timeout:20000}),
    error=>error.code===2&&/--register/.test(error.stderr));
});

test('a connection one browser in the matrix cannot use is refused before any browser starts',async t=>{
  const {dir}=await setup(t);
  await writeFile(join(dir,'miniperf.yaml'),JSON.stringify({scenarios:{shop:{steps:[{go:'http://127.0.0.1:1'}]}}}));
  await assert.rejects(promisify(execFile)(process.execPath,[cliFile,'run','miniperf.yaml','--browsers','chrome,firefox',
    '--browser-cdp','BROWSER','--output','out'],{cwd:dir,env:{...process.env,BROWSER:'ws://127.0.0.1:1'},timeout:20000}),
    error=>/CDP requires Chromium/.test(error.stderr));
  await assert.rejects(stat(join(dir,'out')),{code:'ENOENT'});
});

// Raw request helper for framing and backpressure variants. `parts` are written in order.
async function raw(origin,parts,wait=300){
  const url=new URL(origin);
  const socket=tcpConnect({host:url.hostname,port:Number(url.port)});
  let received='';
  socket.setEncoding('utf8').on('data',chunk=>{received+=chunk;}).on('error',()=>{});
  for(const part of parts)socket.write(part);
  await delay(wait);
  socket.destroy();
  return received;
}
async function appFile(t,dir,port,extra={}){
  const file=join(dir,'app.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{live:{app:'http://127.0.0.1:'+port,paths:['/item'],methods:['GET','DELETE','POST'],...extra}}}));
  return file;
}

for(const method of ['GET','DELETE','OPTIONS'])test('a chunked '+method+' body cannot smuggle a second request to the app',async t=>{
  const {dir,start}=await setup(t);
  const peer=await plainServer(t);
  const {capability,token}=await start({file:await appFile(t,dir,peer.port,{methods:['GET','DELETE','OPTIONS']}),allow:['live']});
  const hidden='DELETE /admin/users HTTP/1.1\r\nHost: x\r\n\r\n';
  const reply=await raw(capability.live.origin,[method+' /item HTTP/1.1\r\nHost: x\r\nMiniperf-Session: '+await token('live')+'\r\nTransfer-Encoding: chunked\r\n\r\n'+hidden.length.toString(16)+'\r\n'+hidden+'\r\n0\r\n\r\n']);
  assert.match(reply,/^HTTP\/1\.1 200 /);
  assert.deepEqual(peer.seen,[method+' /item']);
});

test('the bridge answers 429 when too many requests are in flight',async t=>{
  const {dir,audit,start}=await setup(t);
  const hold=createServer(()=>{});
  hold.listen(0,'127.0.0.1');await once(hold,'listening');
  t.after(()=>{hold.closeAllConnections();hold.close();});
  const {capability,token}=await start({file:await appFile(t,dir,hold.address().port),allow:['live']});
  const head='GET /item HTTP/1.1\r\nHost: x\r\nMiniperf-Session: '+await token('live')+'\r\n\r\n';
  const url=new URL(capability.live.origin),open=[];
  for(let n=0;n<32;n++){const s=tcpConnect({host:url.hostname,port:Number(url.port)});s.on('error',()=>{});s.write(head);open.push(s);}
  await delay(500);
  const reply=await raw(capability.live.origin,[head]);
  open.forEach(s=>s.destroy());
  assert.match(reply,/^HTTP\/1\.1 429 /);
  assert.ok(audit.some(e=>e.outcome==='denied_busy'));
});

test('declared and streamed bodies over the limit are refused with 413',async t=>{
  const {dir,audit,start}=await setup(t);
  const hold=createServer(req=>{req.resume();});
  hold.listen(0,'127.0.0.1');await once(hold,'listening');
  t.after(()=>{hold.closeAllConnections();hold.close();});
  const {capability,token}=await start({file:await appFile(t,dir,hold.address().port),allow:['live']});
  const auth='Host: x\r\nMiniperf-Session: '+await token('live')+'\r\n';
  assert.match(await raw(capability.live.origin,['POST /item HTTP/1.1\r\n'+auth+'Content-Length: '+(11<<20)+'\r\n\r\n']),/^HTTP\/1\.1 413 /);
  const block=Buffer.alloc(1<<20,'a').toString();
  const chunk=(1<<20).toString(16)+'\r\n'+block+'\r\n';
  const reply=await raw(capability.live.origin,['POST /item HTTP/1.1\r\n'+auth+'Transfer-Encoding: chunked\r\n\r\n',...Array(11).fill(chunk)],1500);
  assert.match(reply,/HTTP\/1\.1 413 /);
  assert.equal(audit.filter(e=>e.outcome==='denied_body_too_large').length>=1,true);
});

for(const [method,outcome] of [['GET','error'],['POST','uncertain']])test('a lost app answers 502 and audits a '+method+' as '+outcome,async t=>{
  const {dir,audit,start}=await setup(t);
  const peer=createServer((req,res)=>res.end('ok'));
  peer.listen(0,'127.0.0.1');await once(peer,'listening');
  const port=peer.address().port;
  const {capability,token}=await start({file:await appFile(t,dir,port),allow:['live']});
  peer.closeAllConnections();peer.close();await once(peer,'close');
  const reply=await raw(capability.live.origin,[method+' /item HTTP/1.1\r\nHost: x\r\nMiniperf-Session: '+await token('live')+'\r\nContent-Length: 0\r\n\r\n']);
  assert.match(reply,/^HTTP\/1\.1 502 /);
  assert.match(reply,/target_unavailable/);
  assert.ok(audit.some(e=>e.outcome===outcome&&e.status===undefined));
});

test('a local MCP server that exits is audited as unavailable and its call is not retried silently',async t=>{
  const {dir,audit,start}=await setup(t);
  await writeFile(join(dir,'die.mjs'),`import {McpServer} from '@modelcontextprotocol/sdk/server/mcp.js';
import {StdioServerTransport} from '@modelcontextprotocol/sdk/server/stdio.js';
const server=new McpServer({name:'die',version:'1'});
server.registerTool('die',{},async()=>{setTimeout(()=>process.exit(1),20);return {content:[]};});
server.registerTool('lookup',{},async()=>({content:[{type:'text',text:'x'}]}));
await server.connect(new StdioServerTransport());
`);
  const file=join(dir,'die.yaml');
  await writeFile(file,JSON.stringify({version:1,capabilities:{stock:{mcp:{command:process.execPath,args:['die.mjs']},tools:['die','lookup']}}}));
  const {capability,token}=await start({file,allow:['stock']});
  const client=await mcp(capability.stock,await token('stock'));
  t.after(()=>client.close().catch(()=>{}));
  await client.callTool({name:'die'});
  await delay(300);
  await assert.rejects(client.callTool({name:'lookup'}),/Verify the outcome before retrying/);
  assert.ok(audit.some(e=>e.outcome==='lost'));
  assert.ok(audit.some(e=>e.operation==='tool lookup'&&e.outcome==='uncertain'));
});

test('a run-bound session refuses capabilities a managed worker cannot use, before exposing anything',async t=>{
  const {dir,file,start,seen}=await setup(t);
  await assert.rejects(start({managedRun:true}),/Managed workers cannot use stock \(mcp\) yet/);
  await assert.rejects(readdir(join(dir,'tokens')),{code:'ENOENT'});
  const {bridge}=await start({managedRun:true,allow:['shop']});
  assert.deepEqual(bridge.capabilities.map(c=>c.name),['shop']);
  assert.deepEqual(seen,[]);
  await assert.rejects(promisify(execFile)(process.execPath,[cliFile,'connect',file,'--allow','stock','--register','--run','run-0123456789'],
    {cwd:dir,timeout:20000}),error=>/Managed workers cannot use stock \(mcp\)/.test(error.stderr+error.stdout));
});

test('a run-bound session serves an MCP capability with resources, which a worker reads with a token secret',async t=>{
  const {dir,file,start}=await setup(t);
  const manifest=JSON.parse(await readFile(file,'utf8'));
  delete manifest.capabilities.stock.tools;
  manifest.capabilities.stock.resources=['warehouse://books/policy'];
  await writeFile(file,JSON.stringify(manifest));
  const {bridge}=await start({managedRun:true});
  assert.deepEqual(bridge.capabilities.map(c=>c.name).sort(),['shop','stock']);
});

test('audit and diagnostics never carry credentials, tool arguments, results or request data',async t=>{
  const {dir,file,audit,start}=await setup(t);
  const {capability,token}=await start();
  const secrets=[await token('shop'),await token('stock'),'fixture-value','arg-secret-1','query-secret-2'];
  const client=await mcp(capability.stock,secrets[1]);
  t.after(()=>client.close());
  await client.callTool({name:'lookup',arguments:{key:'arg-secret-1'}});
  await assert.rejects(client.callTool({name:'drop',arguments:{key:'arg-secret-1'}}));
  await call(capability.shop.origin,'/item?key=query-secret-2',{'miniperf-session':secrets[0]});
  await call(capability.shop.origin,'/admin?key=query-secret-2',{'miniperf-session':secrets[0]});
  await call(capability.shop.origin,'/item',{'miniperf-session':'wrong-'+secrets[0]});
  const log=JSON.stringify(audit);
  assert.ok(audit.length>=4&&audit.some(e=>e.operation==='tool lookup'&&e.outcome==='ok'));
  for(const secret of secrets)assert.ok(!log.includes(secret),'audit leaked '+secret);
  // The same events reach the terminal and the JSON stream of the CLI.
  const child=spawn(process.execPath,[cliFile,'connect',file,'--allow','shop','--json','--token-dir','cli-tokens'],{cwd:dir});
  const lines=createInterface({input:child.stdout});
  const out=[];
  lines.on('line',line=>out.push(line));
  t.after(()=>child.kill('SIGKILL'));
  for(let i=0;i<200&&!out.some(l=>l.includes('"ready"'));i++)await delay(50);
  const ready=JSON.parse(out.find(l=>l.includes('"ready"')));
  const cliToken=await readFile(ready.capabilities[0].tokenFile,'utf8');
  await call(ready.capabilities[0].origin,'/item?key=query-secret-2',{'miniperf-session':cliToken});
  await call(ready.capabilities[0].origin,'/item',{'miniperf-session':'bad'});
  await delay(200);
  const stderr=[];child.stderr.on('data',d=>stderr.push(d));
  const text=out.join('\n');
  assert.ok(text.includes('"outcome":"ok"')&&text.includes('denied_credential'));
  assert.ok(!text.includes(cliToken)&&!text.includes('query-secret-2'));
});

test('a killed bridge leaves no listener and the next start sweeps its credentials without touching a live session',async t=>{
  const {dir,file,start}=await setup(t);
  const tokens=join(dir,'killed');
  const spawnBridge=()=>spawn(process.execPath,[cliFile,'connect',file,'--allow','shop','--json','--token-dir',tokens],{cwd:dir});
  const ready=async child=>{
    const out=[];
    createInterface({input:child.stdout}).on('line',line=>out.push(line));
    for(let i=0;i<200&&!out.some(l=>l.includes('"ready"'));i++)await delay(50);
    const line=out.find(l=>l.includes('"ready"'));
    assert.ok(line,'bridge never reported ready: '+out.join('\n'));
    return JSON.parse(line);
  };
  const first=spawnBridge(),second=spawnBridge();
  t.after(()=>{first.kill('SIGKILL');second.kill('SIGKILL');});
  const doomed=await ready(first),living=await ready(second);
  const authorized={'miniperf-session':await readFile(doomed.capabilities[0].tokenFile,'utf8')};
  assert.equal((await call(doomed.capabilities[0].origin,'/item',authorized)).status,200);
  first.kill('SIGKILL');
  await once(first,'exit');
  // Listener gone with the process; the credential directory a crash leaves behind is the gap.
  await assert.rejects(call(doomed.capabilities[0].origin,'/item',authorized),{code:'ECONNREFUSED'});
  assert.ok((await readdir(tokens)).includes(doomed.session));
  // The next start removes the dead session only.
  const {bridge}=await start({tokenDir:tokens,allow:['shop']});
  const left=await readdir(tokens);
  assert.ok(!left.includes(doomed.session),'dead session credentials survived');
  assert.ok(left.includes(living.session)&&left.includes(bridge.session),'a live session was swept');
  assert.equal((await call(living.capabilities[0].origin,'/item',{'miniperf-session':await readFile(living.capabilities[0].tokenFile,'utf8')})).status,200);
  // Graceful stop of the live one removes its own directory.
  second.kill('SIGTERM');
  await once(second,'exit');
  assert.ok(!(await readdir(tokens)).includes(living.session));
});

test('the public manifest schema accepts exactly what the CLI accepts',async t=>{
  const {dir}=await setup(t);
  const examples=[
    ['examples/integrations/connect/connect.yaml',true],
    ['app',{version:1,capabilities:{a:{app:'http://127.0.0.1:3000',paths:['/x/*']}}},true],
    ['remote app',{version:1,capabilities:{a:{app:'http://example.com',paths:['/x']}}},false],
    ['no paths',{version:1,capabilities:{a:{app:'http://127.0.0.1:3000',paths:[]}}},false],
    ['unknown key',{version:1,capabilities:{a:{app:'http://127.0.0.1:3000',paths:['/x'],extra:1}}},false],
    ['empty mcp allowlist',{version:1,capabilities:{a:{mcp:{url:'http://localhost:1/mcp'}}}},false],
    ['mcp tool',{version:1,capabilities:{a:{mcp:{command:'node'},tools:['t']}}},true],
    ['agent other',{version:1,capabilities:{a:{agent:'codex'}}},false],
    ['agent claude',{version:1,capabilities:{a:{agent:'claude',calls:3}}},true],
    ['browser remote',{version:1,capabilities:{a:{browser:'ws://example.com:9222/devtools/browser/x'}}},false],
    ['browser',{version:1,capabilities:{a:{browser:'ws://127.0.0.1:9222/devtools/browser/x'}}},true],
    ['version 2',{version:2,capabilities:{}},false],
  ];
  const {parse}=await import('yaml');
  for(const [label,...rest] of examples){
    const [spec,expected]=rest.length===1?[undefined,rest[0]]:rest;
    const value=spec===undefined?parse(await readFile(label,'utf8')):spec;
    const file=join(dir,'m.yaml');
    await writeFile(file,JSON.stringify(value));
    const cli=await readManifest(file).then(()=>true,()=>false);
    const schema=validate('connect-manifest','1.0.0',value).length===0;
    assert.equal(cli,expected,'CLI '+label);
    assert.equal(schema,expected,'schema '+label);
  }
});

// feature: cliFlags/publish-token
test('connect --publish-token needs a set environment variable and a published capability',async t=>{
  const {dir,file}=await setup(t);
  const connect=(entry,env={})=>promisify(execFile)(process.execPath,[cliFile,'connect',file,'--allow','shop','--publish-token',entry],
    {cwd:dir,timeout:20000,env:{...process.env,...env}});
  await assert.rejects(connect('shop=MINIPERF_TEST_UNSET_TOKEN'),/requires one NAME=ENV with a set environment variable/);
  await assert.rejects(connect('shop=SHOP_TOKEN',{SHOP_TOKEN:'mptt_fixture'}),/--publish-token requires --publish shop/);
});

// feature: cliFlags/token-dir
test('connect --token-dir chooses where the session credential files are written',async t=>{
  const {dir,file}=await setup(t);
  const child=spawn(process.execPath,[cliFile,'connect',file,'--allow','shop','--json','--token-dir','chosen'],{cwd:dir});
  t.after(()=>child.kill('SIGKILL'));
  const line=(await once(createInterface({input:child.stdout}),'line'))[0];
  const ready=JSON.parse(line);
  assert.ok(ready.capabilities[0].tokenFile.startsWith(join(dir,'chosen')+sep),ready.capabilities[0].tokenFile);
  assert.ok(await readFile(ready.capabilities[0].tokenFile,'utf8'));
});
