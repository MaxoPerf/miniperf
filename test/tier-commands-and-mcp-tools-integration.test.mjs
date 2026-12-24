// tier: integration
// The MCP server runs in this process. Its cloud, target, model and browser are real local peers.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {InMemoryTransport} from '@modelcontextprotocol/sdk/inMemory.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {chromium} from 'playwright-core';
import {managedJourneys} from '../dist/index.js';
import {createMcpServer} from '../dist/mcp.js';
import {Client} from './mcp-client.mjs';

const schemaVersion='1.0.0',posix={skip:!['linux','darwin'].includes(process.platform)};
const chrome={skip:!process.env.MINIPERF_TEST_CHROME&&'MINIPERF_TEST_CHROME is not set',timeout:60000};

/** A peer that keeps what it received. `answer` is the current handler. */
async function listen(t,answer){
  const peer={calls:[],answer};
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const part of req)raw+=part;
    const call={method:req.method,url:req.url,headers:req.headers,body:raw&&JSON.parse(raw)};
    peer.calls.push(call);
    peer.answer(call,res,(status,value)=>res.writeHead(status,{'content-type':'application/json'}).end(JSON.stringify(value)));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return Object.assign(peer,{origin:'http://127.0.0.1:'+server.address().port});
}
async function connect(t,files,options){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-tool-peers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,value] of Object.entries(files))await writeFile(join(dir,name),JSON.stringify(value));
  const server=await createMcpServer({workspace:dir,...options});
  const client=new Client({name:'peers',version:'1'},{capabilities:{elicitation:{form:{}}}});
  client.setRequestHandler(ElicitRequestSchema,async()=>({action:'accept',content:{confirm:true}}));
  const [a,b]=InMemoryTransport.createLinkedPair();
  await server.connect(a);await client.connect(b);
  t.after(async()=>{await client.close();await server.close();});
  const call=(name,args)=>client.callTool({name,arguments:{...name!=='browser_session'&&{schemaVersion},...args}});
  return {dir,client,
    async ok(name,args){const reply=await call(name,args);assert.ok(!reply.isError,JSON.stringify(reply.content));return JSON.parse(reply.content[0].text);},
    async refused(name,args,reason){const reply=await call(name,args);assert.equal(reply.isError,true,JSON.stringify(reply.content));assert.match(reply.content[0].text,reason);}};
}
async function until(read,done){
  for(let i=0;i<300;i++){const value=await read();if(done(value))return value;await delay(50);}
  throw Error('Timed out');
}

// feature: mcpTools/cloud_preview mcpTools/cloud_apply mcpTools/cloud_sources mcpTools/cloud_review mcpTools/cloud_compile
// feature: mcpTools/cloud_compile_status mcpTools/cloud_run mcpTools/cloud_status mcpTools/cloud_cancel
test('cloud tools move one project to a server and follow its test, run and cancellation',async t=>{
  process.env.MINIPERF_PEER_CLOUD='token';
  t.after(()=>{delete process.env.MINIPERF_PEER_CLOUD;});
  const testId='tst-0123456789',runId='run-0000000001',key='launch-0001';
  const saved={testId,name:'e2e',revision:'a'.repeat(64),proof:'b'.repeat(64),users:1,count:1,estimatedVuHours:1,browsers:['chrome'],
    placement:{region:'us-east-1',count:1,maxDurationMs:3600000,runnerSize:'s'}};
  const base='/v1/projects/proj-1/miniperf';
  let source,status='running';
  const cloud=await listen(t,({method,url,headers,body},_res,send)=>{
    if(headers.authorization!=='Bearer token'||headers['x-account-id']!=='account-1')return send(401,{});
    const {revision}=body?.payload??{};
    const reply={
      ['GET '+base+'/e2e']:()=>source?[200,source]:[404,{}],
      ['PUT '+base+'/e2e']:()=>{source={revision,digest:revision,sequence:1,payload:body.payload};return [200,{revision,digest:revision,sequence:1}];},
      ['GET '+base+'/sources/revisions']:()=>[200,{sources:[{name:'e2e',revision:source.revision,sequence:1,createdAt:'2026-12-13T10:00:00.000Z'}]}],
      ['GET '+base+'/tests/'+testId+'/review']:()=>[200,saved],
      ['POST '+base+'/compilations']:()=>[200,{state:'pending'}],
      ['POST '+base+'/compilation-receipts']:()=>[200,{state:'ready',name:body.output,revision:'c'.repeat(64)}],
      ['POST '+base+'/receipts']:()=>[200,{found:true,runId,status}],
      'POST /v1/runs':()=>[201,{runId,status:'allocating'}],
      ['POST /v1/runs/'+runId+'/cancel']:()=>{status='cancelled';return [202,{runId,status}];},
    }[method+' '+url];
    send(...reply?reply():[400,{detail:'private-response'}]);
  });
  const destination={origin:cloud.origin,account:'account-1',project:'proj-1',name:'e2e'};
  const review={schemaVersion,destination,test:saved};
  const {confirm}=managedJourneys({...destination,tokenEnv:'MINIPERF_PEER_CLOUD'}).preview(review,key);
  const project={scenarios:{main:{steps:[{assert:true}]}}};
  const s=await connect(t,{'a.yaml':project,'review.json':review},
    {allowWrites:true,allowCloudCancel:true,allowCloudRun:confirm,cloud:{...destination,'token-env':'MINIPERF_PEER_CLOUD'}});

  const push=await s.ok('cloud_preview',{action:'push',path:'a.yaml'});
  assert.equal(push.base,'new');
  assert.equal((await s.ok('cloud_apply',{previewId:push.previewId})).sequence,1);
  await s.refused('cloud_apply',{previewId:push.previewId},/\S/);
  const pull=await s.ok('cloud_preview',{action:'pull',path:'copy'});
  await s.ok('cloud_apply',{previewId:pull.previewId});
  assert.deepEqual(JSON.parse(await readFile(join(s.dir,'copy','a.yaml'),'utf8')),project);
  assert.deepEqual((await s.ok('cloud_sources',{})).sources.map(row=>row.revision),[push.revision]);

  assert.equal((await s.ok('cloud_review',{testId})).users,1);
  const selection={testId,revision:push.revision,output:'copy',maxCalls:3,key};
  assert.equal((await s.ok('cloud_compile',{...selection,apply:true})).state,'pending');
  assert.equal(cloud.calls.at(-1).headers['idempotency-key'],key);
  assert.equal((await s.ok('cloud_compile_status',selection)).state,'ready');

  const run=await s.ok('cloud_run',{path:'review.json',key,apply:true});
  assert.deepEqual([run.runId,run.startsTest],[runId,true]);
  assert.equal((await s.ok('cloud_status',{path:'review.json',key})).receipt.status,'running');
  assert.equal((await s.ok('cloud_cancel',{path:'review.json',key,mode:'graceful'})).status,'cancelled');
  assert.deepEqual(cloud.calls.at(-1).body,{mode:'graceful'});
  assert.equal((await s.ok('cloud_status',{path:'review.json',key})).receipt.status,'cancelled');

  cloud.answer=(_call,_res,send)=>send(403,{detail:'private-response'});
  for(const [name,args] of [['cloud_preview',{action:'diff',path:'a.yaml'}],['cloud_sources',{}],['cloud_review',{testId}],['cloud_compile_status',selection],
    ['cloud_compile',{...selection,apply:true}],['cloud_status',{path:'review.json',key}],['cloud_cancel',{path:'review.json',key,mode:'kill'}]])
    await s.refused(name,args,/^(?!.*private-response)/);
});

// feature: mcpTools/free_runtime_allowance
test('free_runtime_allowance reads a live origin once and never follows a redirect',async t=>{
  const allowance={code:'available',remaining:30,freeRemaining:8,resetAt:new Date(Date.now()+86400000).toISOString()};
  const peer=await listen(t,(_call,_res,send)=>send(200,allowance));
  const s=await connect(t,{},{allowFreeCheck:peer.origin});
  assert.deepEqual(await s.ok('free_runtime_allowance',{}),{schemaVersion,startsTest:false,...allowance});
  assert.deepEqual(peer.calls.map(c=>[c.method,c.url]),[['GET','/v1/miniperf/runtime/allowance']]);
  peer.answer=(_call,res)=>res.writeHead(302,{location:'/elsewhere'}).end();
  await s.refused('free_runtime_allowance',{},/unavailable/);
  assert.equal(peer.calls.length,2);
});

// feature: mcpTools/run_review mcpTools/run_start mcpTools/run_status mcpTools/run_control mcpTools/run_cancel
test('run tools change and drain a journey that holds real requests',{...posix,timeout:60000},async t=>{
  const held=[];
  const shop=await listen(t,(_call,res)=>held.push(res));
  const s=await connect(t,{'a.yaml':{scenarios:{smoke:{steps:[{request:{url:shop.origin+'/api'}}]}},
    execution:[{scenario:'smoke',concurrency:2,initialConcurrency:1,duration:'8s',arrivalRate:4}]}},{allowLocalRun:shop.origin});
  const {reviewId,plan:{planDigest}}=await s.ok('run_review',{path:'a.yaml'});
  assert.equal(shop.calls.length,0);
  const {runId}=await s.ok('run_start',{reviewId,planDigest});
  const status=()=>s.ok('run_status',{runId,planDigest});
  const bind=({actor})=>({runId,planDigest,actorId:actor.actorId,registrationId:actor.registrationId,expectedRevision:actor.revision});
  const one=await until(status,({actor})=>actor?.busy===1&&held.length===1);
  await s.refused('run_control',{...bind(one),target:3},/approved worker limit/);
  assert.equal((await s.ok('run_control',{...bind(one),target:2})).receipt.status,'applied');
  const two=await until(status,({actor})=>actor?.busy===2&&held.length===2);
  await s.refused('run_cancel',bind(one),/no longer current/);
  const stopping=s.ok('run_cancel',bind(two));
  await until(status,({state,actor})=>state==='exited'||actor?.draining===2);
  for(const res of held)res.end('ok');
  await stopping;
  assert.equal((await until(status,({state})=>state==='exited')).exitCode,0);
  assert.deepEqual(shop.calls.map(c=>c.url),['/api','/api']);
});

/** Answers like a vision or text model: `outcome` for an assertion. */
const modelPeer=t=>listen(t,({body},_res,send)=>{
  const {content}=body.messages[1];
  const {evidence}=JSON.parse(typeof content==='string'?content:content[0].text);
  const decision={schemaVersion:2,kind:'assertion',observationId:evidence.observationId,outcome:JSON.stringify(evidence).includes('Paid')?'pass':'fail'};
  send(200,{choices:[{message:{content:JSON.stringify({decision})},finish_reason:'stop'}]});
});
const paid={ai:{mode:'runtime',action:'assert',instruction:'Is the order paid?'}};

// feature: mcpTools/journey_debug mcpTools/journey_http_ai_debug
test('GET debug tools report each response and the model verdict on it',posix,async t=>{
  let state='Paid';
  const shop=await listen(t,({url},_res,send)=>url==='/order'?send(200,{state}):send(404,{}));
  const model=await modelPeer(t);
  const get=path=>({request:{method:'GET',url:shop.origin+path,status:200}});
  const s=await connect(t,{'get.yaml':{scenarios:{shop:{steps:[get('/order'),get('/missing'),get('/order')]}}},
    'ai.yaml':{version:1,execution:[{scenario:'shop',executor:'http',concurrency:1,iterations:1}],scenarios:{shop:{steps:[get('/order'),paid]}}}},
    {allowLocalRun:shop.origin,httpAi:{origin:model.origin,model:'fixture'}});
  const report=await s.ok('journey_debug',{path:'get.yaml'});
  assert.deepEqual([report.passed,report.failedStep,report.samples.map(x=>x.responseCode)],[false,2,['200','404']]);
  assert.deepEqual(shop.calls.map(c=>c.url),['/order','/missing']);
  assert.deepEqual(await s.ok('journey_http_ai_debug',{path:'ai.yaml'}),{schemaVersion,passed:true,requests:1,decisions:1,failedAssertions:0});
  state='Open';
  const failed=await s.ok('journey_http_ai_debug',{path:'ai.yaml'});
  assert.deepEqual([failed.passed,failed.failedAssertions],[false,1]);
  assert.equal(model.calls.length,2);
});

for(const [prefix,action] of [['journey_debug_','assertText'],['journey_ai_debug_','ai']])
// feature: mcpTools/journey_debug_start mcpTools/journey_debug_status mcpTools/journey_debug_control mcpTools/journey_debug_snapshot
// feature: mcpTools/journey_ai_debug_start mcpTools/journey_ai_debug_status mcpTools/journey_ai_debug_control
test(prefix+'* steps a page in Chrome and ends with the verdict of its last step',chrome,async t=>{
  let text='Paid';
  const shop=await listen(t,(_call,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<main><p>'+text+'</p><button disabled>Pay</button></main>'));
  const model=await modelPeer(t);
  const last=action==='ai'?paid:{assertText:{css:'p',expected:'Paid'}};
  const s=await connect(t,{'a.yaml':{scenarios:{shop:{steps:[{go:shop.origin+'/app'},last]}}}},
    {allowBrowserDebug:shop.origin,...(action==='ai'&&{debugAI:{origin:model.origin,model:'vision'}})});
  const tool=(name,args)=>s.ok(prefix+name,args);
  for(const [shown,verdict] of [['Paid','passed'],['Open','failed']]){
    text=shown;
    const {sessionId,revision}=await tool('start',{path:'a.yaml'});
    const settled=()=>until(()=>tool('status',{sessionId}),({state})=>!['running','pausing'].includes(state));
    await tool('control',{sessionId,revision,command:'step'});
    const opened=await settled();
    assert.deepEqual([opened.state,opened.step,opened.action],['paused',2,action]);
    const {nodes}=await s.ok('journey_debug_snapshot',{sessionId,revision:opened.revision});
    assert.deepEqual(nodes.map(node=>[node.tag,node.depth,node.disabled]),[['main',0,false],['p',1,false],['button',1,true]]);
    await s.refused('journey_debug_snapshot',{sessionId,revision},/latest paused/);
    await tool('control',{sessionId,revision:opened.revision,command:'resume'});
    assert.equal((await settled()).state,verdict);
  }
  assert.equal(model.calls.length,action==='ai'?2:0);
});

// feature: mcpTools/browser_session
test('browser_session holds a client of a real browser while it is paused',chrome,async t=>{
  const shop=await listen(t,(_call,res)=>res.end('<title>Shop</title>'));
  const s=await connect(t,{},{allowBrowserDebug:shop.origin});
  const tool=args=>s.ok('browser_session',args);
  assert.ok((await tool({action:'list'})).browsers.some(row=>row.browser==='chrome'||row.name==='chrome'));
  const {id:session,endpoint}=await tool({action:'open',browser:'chrome'});
  const browser=await chromium.connect(endpoint);
  const page=await browser.newPage();
  assert.equal((await tool({action:'pause',session})).state,'paused');
  const opened=page.goto(shop.origin);
  await delay(300);
  assert.equal(shop.calls.length,0);
  assert.equal((await tool({action:'resume',session})).state,'running');
  await opened;
  assert.equal(await page.title(),'Shop');
  assert.equal((await tool({action:'close',session})).state,'closed');
  await s.refused('browser_session',{action:'inspect',session},/\S/);
});
