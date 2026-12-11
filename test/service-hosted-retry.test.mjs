import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {createCloudProvisioner} from '../dist/services/hosted.js';

const testPath='/api/v4/tests/7', start=testPath+'/start', master='/api/v4/masters/9';
const status=master+'/status', full=master+'/full', thresholds=master+'/reports/thresholds?external=false&source=default';
const aggregate=master+'/reports/aggregatereport/data', errors=master+'/reports/errorsreport/data?noDataError=false';

async function fixture(t, failures, options={},settings={}) {
  const calls=[], waits=[], reports=[], logs=[];
  const data=new Map([[testPath,{id:7}],[start,{id:9}],[status,{progress:140}],[full,{hasThresholds:true}],
    [thresholds,{data:[]}],[aggregate,[]],[errors,[]]]);
  const server=createServer((req,res)=>{
    const path=req.url; calls.push([req.method,path]);
    const next=failures[path]?.shift();
    if(next==='disconnect'){req.socket.destroy();return;}
    if(next==='hang')return;
    if(next==='malformed'){res.end('{');return;}
    if(next==='error'){res.end('{"error":"private-response-text"}');return;}
    if(next==='shape'){res.end('{"result":null}');return;}
    res.writeHead(next || 200,{'content-type':'application/json'});res.end(JSON.stringify({result:data.get(path) ?? {}}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>new Promise(done=>{server.close(done);server.closeAllConnections();}));
  const cloud=createCloudProvisioner({},{address:'http://127.0.0.1:'+server.address().port,'test-id':7,token:'private-token',...settings},
    {explicitHosted:true,waitForRetry:async ms=>{waits.push(ms);},onRemoteResults:async (_result,report)=>reports.push(report),
     output:message=>logs.push(message),...options});
  return {cloud,waits,reports,logs,calls,count:path=>calls.filter(([,p])=>p===path).length};
}

test('BZA read policies recover a failed lookup, status, aggregate and error report with one start',async t=>{
  t.mock.method(Math,'random',()=>0.5);
  const f=await fixture(t,{[testPath]:[403,'malformed','error'],[status]:[429,'disconnect',503],[aggregate]:[502],[errors]:[500]},
    {},{timeout:'650ms'});
  await f.cloud.prepare();await f.cloud.startup();assert.equal(await f.cloud.check(),true);
  assert.deepEqual(f.waits,[1000,1500,2250,1000,1500,2250,650,650]);
  assert.deepEqual([testPath,start,status,full,thresholds,aggregate,errors].map(f.count),[4,1,4,1,1,2,2]);
  assert.equal(f.reports.length,1);
  assert.doesNotMatch(f.logs.join(' '),/private-token|private-response-text/);
});
test('BZA read budgets stop on their last failure and preserve the error',async t=>{
  const cases=[[testPath,10],[status,5],[aggregate,2],[errors,2],[full,1],[thresholds,1]];
  for(const [path,limit] of cases){
    const f=await fixture(t,{[path]:Array(limit).fill(503)});
    await assert.rejects(async()=>{await f.cloud.prepare();await f.cloud.startup();await f.cloud.check();},/Provider request failed \(503\)/);
    assert.equal(f.count(path),limit,path);
    assert.equal(f.waits.length,limit-1);
  }
  const f=await fixture(t,{[status]:['shape']});
  await f.cloud.prepare();await f.cloud.startup();await assert.rejects(f.cloud.check(),/incomplete/);
  assert.deepEqual(f.waits,[]);
});
test('failed start, shutdown and report download each send a single request',async t=>{
  for(const reason of ['disconnect',503]){
    const f=await fixture(t,{[start]:[reason]});
    await f.cloud.prepare();await assert.rejects(f.cloud.startup(),/Provider request failed/);
    await f.cloud.shutdown();
    assert.equal(f.count(start),1);assert.deepEqual(f.waits,[]);
  }
  const cancel=master+'/terminate',csv='/api/v4/data/dump?masterId=9&fileName=report';
  const f=await fixture(t,{[cancel]:[500],[csv]:[500]});
  await f.cloud.prepare();await f.cloud.startup();await assert.rejects(f.cloud.shutdown(),/500/);
  assert.equal(f.count(cancel),1);
  await f.cloud.check();await assert.rejects(f.reports[0].csv('report.csv'),/500/);
  assert.equal(f.count(csv),1);assert.deepEqual(f.waits,[]);
});
test('per-attempt timeout can recover and cancellation interrupts a real scheduled backoff',async t=>{
  const f=await fixture(t,{[status]:['hang']},{},{timeout:'120ms'});
  await f.cloud.prepare();await f.cloud.startup();await f.cloud.check();assert.equal(f.count(status),2);
  const controller=new AbortController();
  const g=await fixture(t,{[testPath]:[503]}, {waitForRetry:undefined,output:()=>controller.abort(Error('operator cancelled'))});
  await assert.rejects(g.cloud.prepare({signal:controller.signal}),/abort|cancelled/i);
  assert.equal(g.count(testPath),1);
  const h=await fixture(t,{});await assert.rejects(h.cloud.prepare({signal:controller.signal}),/operator cancelled/);
  assert.equal(h.calls.length,0);
});
