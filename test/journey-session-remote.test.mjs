// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {StdioClientTransport} from '@modelcontextprotocol/sdk/client/stdio.js';
import {ElicitRequestSchema} from '@modelcontextprotocol/sdk/types.js';
import {Client} from './mcp-client.mjs';
import * as mp from '@maxoperf/miniperf';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const runId='run-0123456789',id='session-42',token='fixture-secret',accountId='acc-12345';
// The qualification suite can run for longer than a lease before these tests start.
// Give each test its own session while keeping expiry fixed throughout its requests.
const runningSession=()=>({id,runId,browser:'chromium',state:'running',viewport:{width:1278,height:631},
  leaseExpiresAt:Date.now()+600000,protocols:{playwright:true,cdp:false,webdriver:true},version:4});
const hidden={endpoint:'wss://private.invalid/?key=sentinel',webdriver:{endpoint:'sensitive'},token};
const safe=value=>assert.doesNotMatch(JSON.stringify(value),/private\.invalid|sentinel|sensitive|fixture-secret/);

async function fixture(t,respond){
  const calls=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const call={method:req.method,url:req.url,body:raw?JSON.parse(raw):undefined};
    calls.push(call);
    res.setHeader('content-type','application/json');
    if(req.headers.authorization!=='Bearer '+token||req.headers['x-account-id']!==accountId){
      res.writeHead(403).end(JSON.stringify(hidden));return;
    }
    const result=respond(call,res);
    res.end(typeof result==='string'?result:JSON.stringify(result));
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const url='http://127.0.0.1:'+server.address().port+'/v1/ai-steps/browser-sessions';
  const env={MINIPERF_FLEET_SESSIONS_URL:url,MINIPERF_FLEET_SESSIONS_TOKEN:token,
    MINIPERF_FLEET_SESSIONS_ACCOUNT_ID:accountId,MINIPERF_FLEET_SESSIONS_RUN_ID:runId};
  const command=(...args)=>promisify(execFile)(process.execPath,[cli,'browser','sessions','fleet',...args],{env,timeout:15000});
  return {calls,env,command,url,options:{url,token,runId,accountId}};
}

test('browser sessions list and control existing fleet sessions with no credentials or endpoints',async t=>{
  const record=runningSession();
  let row=record;
  const {command,calls}=await fixture(t,({method,url})=>{
    if(method==='GET')return {sessions:[{...row,...hidden,viewport:{...hidden,...row.viewport},protocols:{...hidden,...row.protocols}}]};
    row={...row,version:row.version+1,state:{pause:'paused',takeover:'takenOver',resume:'running',close:'closed'}[url.split('/').at(-1)]};
    return {...row,...hidden};
  });
  const result=await command('list');
  safe(result);
  assert.deepEqual(JSON.parse(result.stdout),{sessions:[record]});
  for(const action of ['pause','takeover','resume','close']){
    const version=row.version;
    const reply=await command(action,id);
    safe(reply);
    assert.deepEqual(JSON.parse(reply.stdout),row);
    assert.deepEqual(calls.at(-1),{method:'POST',url:'/v1/ai-steps/browser-sessions/'+id+'/'+action,body:{runId,version}});
  }
  for(const c of calls.filter(c=>c.method==='GET'))assert.equal(c.url,'/v1/ai-steps/browser-sessions?runId='+runId);
});

test('remote discovery refuses expired leases before listing any sessions',async t=>{
  const record=runningSession();
  const {options,calls}=await fixture(t,()=>({sessions:[record,{...record,id:'expired',leaseExpiresAt:1}]}));
  for(const provider of ['fleet','third-party']){
    await assert.rejects(mp.remoteBrowserSessions(provider,options).discover(),{code:'lease-expired'});
  }
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('fleet discovery requires a positive viewport and a lease before control',async t=>{
  const record=runningSession();
  let current;
  const {options,calls}=await fixture(t,()=>({sessions:[current]}));
  const client=mp.remoteBrowserSessions('fleet',options);
  for(const partial of [{viewport:undefined},{viewport:{width:10,height:0}},{viewport:{width:0.1,height:2}},{leaseExpiresAt:undefined}]){
    current={...record,...partial};
    await assert.rejects(client.discover(),/Invalid/);
  }
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('remote controls reject expired nonterminal receipts but allow confirmed closure after expiry',async t=>{
  const record=runningSession();
  let response;
  const {options}=await fixture(t,({method})=>method==='GET'?{sessions:[record]}:response);
  for(const provider of ['fleet','third-party']){
    const client=mp.remoteBrowserSessions(provider,options);
    response={...record,version:5,state:'paused',leaseExpiresAt:1};
    await assert.rejects(client.control(id,'pause'),/unconfirmed/);
    response={...response,state:'closed'};
    assert.deepEqual(await client.control(id,'close'),response);
  }
});

// Bug: a renewed lease hid expiry of the lease used to authorize a write.
// Fix: only a terminal close can be confirmed after the discovered lease ends.
test('a renewed lease cannot confirm a delayed pause after discovery expires',async t=>{
  const record=runningSession();
  let now=100;
  t.mock.method(Date,'now',()=>now);
  const {options,calls}=await fixture(t,({method,url})=>{
    if(method==='GET')return {sessions:[{...record,leaseExpiresAt:101}]};
    now=200;
    return {...record,version:5,state:url.endsWith('/close')?'closed':'paused',leaseExpiresAt:300};
  });
  for(const provider of ['fleet','third-party']){
    const client=mp.remoteBrowserSessions(provider,options);
    now=100;
    await assert.rejects(client.control(id,'pause'),/unconfirmed/);
    now=100;
    assert.equal((await client.control(id,'close')).state,'closed');
  }
  assert.equal(calls.filter(c=>c.method==='POST').length,4);
});

test('third-party sessions report their own protocols and only offer commands they can perform',async t=>{
  const third={id,runId,browser:'safari',protocols:{playwright:false,cdp:false,webdriver:true},
    state:'takenOver',actions:['click','resume','close']};
  const {options,calls}=await fixture(t,({method})=>method==='GET'?{sessions:[third]}:{...third,state:'running',actions:['close']});
  const provider=mp.remoteBrowserSessions('third-party',options);
  assert.deepEqual(await provider.inspect(id),third);
  await assert.rejects(provider.control(id,'click'),/Unsupported/);
  assert.equal((await provider.control(id,'resume')).state,'running');
  assert.deepEqual(calls.at(-1).body,{runId});
});

test('fleet controls bind approval to the discovered version and never replay a stale write',async t=>{
  const record=runningSession();
  let current={...record,version:0};
  const {options,calls}=await fixture(t,({method,body},res)=>{
    if(method==='GET')return {sessions:[current]};
    if(body.version!==current.version){
      res.statusCode=409;
      return hidden;
    }
    assert.fail('control was sent against a revision that was never approved');
  });
  const provider=mp.remoteBrowserSessions('fleet',options);
  await assert.rejects(provider.control(id,'pause',undefined,async()=>{
    current={...current,version:1};
    return true;
  }),/state changed/);
  assert.deepEqual(calls.map(c=>c.method),['GET','POST']);
  assert.deepEqual(calls.at(-1).body,{runId,version:0});
  current={...current,version:undefined};
  await assert.rejects(provider.control(id,'close'),/Invalid/);
  assert.equal(calls.at(-1).method,'GET');
});

test('third-party browser sessions fail closed on mismatched owners, stale state and unsupported operations',async t=>{
  const record=runningSession();
  let rows;
  const {options,calls}=await fixture(t,()=>({sessions:rows}));
  const client=mp.remoteBrowserSessions('third-party',options);
  for(const [data,reason] of [
    [[{...record,runId:'other'}],/run/],
    [[],/run/],
    [[record,record],/invalid/i],
    [[{...record,actions:['close']}],/support/],
    [[{...record,leaseExpiresAt:1}],/expired/],
    [[{...record,state:'paused'}],/state/],
    [[{...record,protocols:{playwright:true}}],/invalid/i],
    [[{...record,id:token}],/invalid/i],
  ]){
    rows=data;
    await assert.rejects(client.control(id,'pause'),reason);
  }
  await assert.rejects(client.control('../private','pause'));
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('third-party provider reports only confirmed changes and refuses unsafe destinations',async t=>{
  const record=runningSession();
  let status=200;
  let reply;
  const {options,calls}=await fixture(t,({method},res)=>{
    if(method==='GET')return {sessions:[record]};
    res.statusCode=status;
    if(status===307)res.setHeader('location','/redirect');
    return reply;
  });
  for(const url of ['http://example.org','https://user:pass@example.org',options.url+'?key=x',options.url+'#fragment']){
    assert.throws(()=>mp.remoteBrowserSessions('third-party',{...options,url}),/URL/);
  }
  const client=mp.remoteBrowserSessions('third-party',options);
  const updated={...record,state:'paused',version:5};
  for(const data of [{...updated,id:'elsewhere'},{...updated,runId:'other'},record,{...updated,version:4},{...updated,version:undefined},'{"id":"invalid","id":"duplicate"}']){
    reply=data;
    await assert.rejects(client.control(id,'pause'),/unconfirmed/);
  }
  reply=hidden;
  for(status of [403,409,410,307,503]){
    await assert.rejects(client.control(id,'pause'),err=>{safe(err.message);return /run|expired|state|unconfirmed/i.test(err.message);});
  }
  assert.equal(calls.some(c=>c.url==='/redirect'),false);
  assert.equal(calls.filter(c=>c.method==='POST').length,11);
});

test('MCP remote browser control requires the configured provider, write permission and approval',async t=>{
  const record=runningSession();
  const dir=await mkdtemp(join(tmpdir(),'mp-remote-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const {env,calls}=await fixture(t,({method})=>method==='GET'?{sessions:[{...record,...hidden}]}:{...record,state:'paused',version:5});
  let confirmed=false;
  async function connect(enabled,writes){
    const c=new Client({name:'remote',version:'1'},{capabilities:{elicitation:{form:{}}}});
    c.setRequestHandler(ElicitRequestSchema,async({params})=>{
      safe(params.message);assert.match(params.message,/pause.*session-42.*run-0123456789/);
      return confirmed?{action:'accept',content:{confirm:true}}:{action:'decline'};
    });
    await c.connect(new StdioClientTransport({command:process.execPath,args:[cli,'mcp','--workspace',dir,'--allow-browser-debug','http://127.0.0.1:41417',...(writes?['--allow-writes']:[])],
      env:{...env,MINIPERF_FLEET_SESSIONS_ALLOW_MCP:enabled?'1':'0'},stderr:'ignore'}));
    t.after(()=>c.close());
    return async(action,session)=>{
      const result=await c.callTool({name:'browser_session',arguments:{provider:'fleet',action,session}});
      safe(result);return JSON.parse(result.content[0].text);
    };
  }
  const blocked=await connect(false,false);
  assert.match((await blocked('list')).error,/enabled/);
  assert.equal(calls.length,0);
  const reader=await connect(true,false);
  assert.deepEqual(await reader('list'),{sessions:[record]});
  assert.match((await reader('pause',id)).error,/allow-writes/);
  const writer=await connect(true,true);
  assert.match((await writer('pause',id)).error,/approval/);
  assert.equal(calls.some(c=>c.method==='POST'),false);
  confirmed=true;
  assert.equal((await writer('pause',id)).state,'paused');
  assert.equal(calls.filter(c=>c.method==='POST').length,1);
});
