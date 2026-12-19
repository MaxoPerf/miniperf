import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { parseCsvRows } from '../dist/csv.js';
import { apiNativePlan } from '../dist/journey/api-native-plan.js';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';
import { startControlHost } from './fixtures/control-host.mjs';

const jmeter = process.env.MINIPERF_JMETER_PATH;
const native = { skip: !jmeter && 'Requires native JMeter', timeout: 60000 };
const request = (id, method='GET') => ({id,request:{url:'BASE/'+id,method,status:202}});
const branch = {id:'ready',if:{ai:'Is it ready?'},then:[request('receipt')],else:[request('pending')]};

async function run(t, values, {reply, protocol='3', steps=[request('order'),branch],iterations=1,failed=false,shard,timeout=50000}={}) {
  const calls = [], headers=[];
  const server = createServer((req,res)=>{
    calls.push(req.url);
    headers.push(req.headers['x-test']);
    if (req.url==='/echo') {
      res.writeHead(202,{'Content-Type':'text/plain','Set-Cookie':'session=test-cookie-value'}).end('test-cookie-value');
      return;
    }
    res.writeHead(202,{'Content-Type':'text/plain'}).end(req.url==='/status'?'Check '+calls.length:'Awaiting stock');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const base='http://127.0.0.1:'+server.address().port;
  const token='offline_test_grant'.repeat(2);
  const host=await startControlHost(values,{token,reply});
  t.after(()=>host.close());
  const cwd=await mkdtemp(join(tmpdir(),'jmeter-controls-'));
  t.after(()=>rm(cwd,{recursive:true,force:true}));
  const plan=apiNativePlan(JSON.stringify({version:1,headers:{'X-Test':'shop'},
    execution:[{scenario:'Shop',executor:'http',iterations}],scenarios:{Shop:{steps}}}).replaceAll('BASE',base));
  const files=jmeterApiExport({...plan,shard},10000);
  assert.ok(!JSON.stringify(files).includes(token));
  for (const [file,source] of Object.entries(files)) await writeFile(join(cwd,file),source);
  const {stdout,stderr}=await promisify(execFile)(jmeter,['-n','-t','main.jmx','-l','results.jtl','-j','jmeter.log'],{
    cwd,timeout,signal:t.signal,env:{PATH:process.env.PATH,JAVA_HOME:process.env.JAVA_HOME,
      HOME:cwd,TMPDIR:cwd,HEAP:'-Xms64m -Xmx256m',JAVA_TOOL_OPTIONS:'-XX:ActiveProcessorCount=2',
      MINIPERF_RUNTIME_PORT:new URL(host.origin).port,MINIPERF_RUNTIME_TOKEN:token,MINIPERF_RUNTIME_PROTOCOL:protocol}});
  const log=await readFile(join(cwd,'jmeter.log'),'utf8');
  const results=await readFile(join(cwd,'results.jtl'),'utf8');
  assert.ok(!(log+results+stdout+stderr).includes(token));
  assert.ok(!(log+results+stdout+stderr+JSON.stringify(host.requests)).includes('test-cookie-value'));
  if (failed) assert.match(log,/MiniPerf control failed/);
  else assert.doesNotMatch(log,/ERROR /);
  const [columns,...rows]=parseCsvRows(results,true,'JMeter results');
  const samples=rows.map(row=>[row[columns.indexOf('label')],row[columns.indexOf('success')]]);
  assert.ok(headers.every(value=>value==='shop'));
  return {calls,samples,frames:host.requests};
}

test('JMeter selects only the false arm and keeps bridge exchanges outside JTL',native,async t=>{
  const {calls,samples,frames}=await run(t,[false]);
  assert.deepEqual(calls,['/order','/pending']);
  assert.deepEqual(samples,[['order','true'],['pending','true']]);
  assert.deepEqual(frames.map(f=>f.kind),['handshake','visit-start','observation','acknowledgement','terminal']);
  assert.deepEqual(frames[2].evidence,{status:202,body:'Awaiting stock'});
  assert.equal(frames[4].outcome,'passed');
  assert.deepEqual(frames[4].skippedSlots,['then']);
});

const refresh={url:'BASE/status',method:'GET'};
const bounds={maxAttempts:2,timeout:'10s',interval:'10ms',refresh};
test('JMeter waits with fresh samples and executes only the saved branch and selected case',native,async t=>{
  const steps=[
    request('order','POST'),
    {decide:{ai:'Paid?'},save:'paid'},
    {if:'${paid}',then:[request('receipt')],else:[{waitFor:{ai:'Approved?',...bounds}}]},
    {if:'${paid}',then:[request('bill')]},
    request('state'),
    {switch:{ai:'Status?'},cases:{ready:[request('collect')],cancelled:[request('return')]}},
  ];
  const {calls,samples,frames}=await run(t,[false,false,true,'cancelled'],{steps});
  assert.deepEqual(calls,['/order','/status','/status','/state','/return']);
  assert.deepEqual(samples.map(([label])=>label),['order','steps[2].else[0]','steps[2].else[0]','state','return']);
  assert.deepEqual(frames.filter(f=>f.kind==='observation').map(f=>[f.attempt,f.evidence.body]),
    [[1,'Awaiting stock'],[1,'Check 2'],[2,'Check 3'],[1,'Awaiting stock']]);
  assert.deepEqual(frames.at(-1).skippedSlots,['cases.ready']);
});

test('JMeter identifies nested visits by worker, iteration and body index',native,async t=>{
  const steps=[{repeat:2,until:{ai:'Finished?'},timeout:'10s',interval:'10ms',refresh,steps:[
    {while:{ai:'More?'},...bounds,do:[request('next')]},
  ]}];
  const {calls,frames}=await run(t,[false,false,true,false,true,false,true],{
    steps,iterations:2,shard:{index:1,count:3}});
  assert.deepEqual(calls,['/status','/status','/status','/next','/status','/status','/status','/status']);
  const starts=frames.filter(f=>f.kind==='visit-start');
  assert.equal(new Set(starts.map(f=>f.visitId)).size,5);
  assert.deepEqual(starts.map(f=>[f.user,f.iteration,f.loop]),[[2,1,[]],[2,1,[1]],[2,1,[2]],[2,2,[]],[2,2,[1]]]);
  assert.deepEqual(frames.filter(f=>f.kind==='terminal').map(f=>[f.bodyCount,f.skippedSlots]),
    [[0,['do']],[1,[]],[2,[]],[0,['do']],[1,[]]]);
});

for (const [name,options,calls] of [
  ['old protocol',{protocol:'2'},[]],
  ['missing negotiation',{reply:(f,ok)=>f.kind==='handshake'?{}:ok},[]],
  ['stale observation',{reply:(f,ok)=>f.kind==='observation'?{...ok,observationId:'stale'}:ok},['/order']],
  ['string boolean',{reply:(f,ok)=>f.kind==='observation'?{...ok,value:'false'}:ok},['/order']],
  ['missing acknowledgement',{reply:(f,ok)=>f.kind==='acknowledgement'?{}:ok},['/order']],
  ['missing terminal receipt',{reply:(f,ok)=>f.kind==='terminal'?{}:ok},['/order','/pending']],
]) test('JMeter stops on '+name,native,async t=>{
  const result=await run(t,[false],{steps:[request('order'),branch,request('later')],...options,failed:true});
  assert.deepEqual(result.calls,calls);
  assert.equal(result.samples.length,calls.length);
});

test('a true final while check allows its body and reports exhaustion without an extra poll',native,async t=>{
  const steps=[{while:{ai:'Next?'},...bounds,steps:[request('next')]},request('later')];
  const {calls,frames}=await run(t,[true,true],{steps,failed:true});
  assert.deepEqual(calls,['/status','/next','/status','/next']);
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.equal(frames.at(-1).bodyCount,2);
});

test('JMeter bounds a think time by its enclosing loop deadline',native,async t=>{
  const delayed=request('slow');
  delayed.request.thinkTime='45s';
  const steps=[{repeat:2,until:{ai:'Ready?'},timeout:'3s',interval:'10ms',refresh,steps:[delayed]},request('later')];
  const {calls,frames}=await run(t,[true],{steps,failed:true,timeout:30000});
  assert.deepEqual(calls,['/slow']);
  assert.equal(frames.at(-1).outcome,'operational_failure');
  assert.equal(frames.at(-1).observationId,null);
});

test('JMeter stops before a new iteration after a failed loop body',native,async t=>{
  const failed=request('failed');
  failed.request.status=200;
  const steps=[request('order','POST'),{while:{ai:'Next?'},...bounds,steps:[failed]}];
  const {calls,samples,frames}=await run(t,[true],{steps,failed:true,iterations:2});
  assert.deepEqual(calls,['/order','/status','/failed']);
  assert.deepEqual(samples.at(-1),['failed','false']);
  assert.equal(frames.at(-1).outcome,'operational_failure');
});

test('JMeter compares a saved label twice without another inference',native,async t=>{
  const steps=[request('order'),{decide:{ai:'State?',choices:['ready','cancelled']},save:'state'},
    {if:'${state} == "ready"',then:[request('receipt')],else:[request('cancel')]},
    {if:{actual:'${state}',equals:'cancelled'},then:[request('refund')]}];
  const {calls,frames}=await run(t,['cancelled'],{steps});
  assert.deepEqual(calls,['/order','/cancel','/refund']);
  assert.equal(frames.filter(f=>f.kind==='observation').length,1);
});

test('JMeter refuses echoed cookie evidence without a provider call',native,async t=>{
  const {calls,frames}=await run(t,[true],{steps:[request('echo'),branch],failed:true});
  assert.deepEqual(calls,['/echo']);
  assert.deepEqual(frames.map(f=>f.kind),['handshake','visit-start','terminal']);
  assert.equal(frames.at(-1).outcome,'operational_failure');
});

test('JMeter rejects unsafe JMX expressions and missing or reused request leaves',()=>{
  const yaml=JSON.stringify({version:1,execution:[{scenario:'Shop',executor:'http'}],
    scenarios:{Shop:{steps:[request('order'),branch]}}}).replaceAll('BASE','https://shop.example');
  const plan=apiNativePlan(yaml);
  const files=jmeterApiExport(plan,10000);
  assert.ok(!JSON.stringify(files).includes(branch.if.ai));
  const [order,gate]=plan.control;
  for (const control of [[order], [order,order,gate], [order,{...gate,path:'${__P(injected,1)}'}],
    [order,{...gate,children:{...gate.children,"cases.invalid'":[]} }]])
    assert.throws(()=>jmeterApiExport({...plan,control},10000),/JMeter control/);
});
