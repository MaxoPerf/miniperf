import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {ResultAggregator} from '../dist/results.js';
import {createCloudProvisioner,createExternalReporter} from '../dist/services/hosted.js';
async function fixture(t) {
  const calls=[];let failThreshold=false,progress=140;
  const server=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    calls.push({url:req.url,method:req.method,headers:req.headers,body:body?JSON.parse(body):undefined});res.setHeader('content-type','application/json');
    let value={};
    if(req.url==='/api/v4/tests/7') value={result:{id:7}};
    else if(req.url==='/api/v4/tests/7/start') value={result:{id:9}};
    else if(req.url==='/api/v4/masters/9/status') value={result:{progress}};
    else if(req.url==='/api/v4/masters/9/full') value={result:{sessions:[],hasThresholds:true}};
    else if(req.url.startsWith('/api/v4/masters/9/reports/thresholds')) value={result:{data:[{success:!failThreshold}]}};
    else if(req.url.includes('aggregatereport')) value={result:[{label:'checkout'}]};
    else if(req.url.includes('errorsreport')) value={result:[]};
    else if(req.url==='/api/v4/masters/9/terminate') value={result:true};
    else if(req.url==='/api/v4/sessions' || req.url==='/api/v4/tests/7/start-external') value={result:{session:{id:3,testId:7,userId:2},master:{id:9},signature:'private-signature'}};
    else if(req.url.startsWith('/submit.php')) value={response_code:200};
    else if(req.url.startsWith('/api/v4/sessions/3/')) value={result:true};
    else {res.statusCode=404;value={error:'not found'};}
    res.end(JSON.stringify(value));
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  return {calls,fail:()=>failThreshold=true,waiting:()=>progress=100, origin:`http://127.0.0.1:${server.address().port}`};
}
const opts=(origin,extra={})=>({explicitHosted:true,results:new ResultAggregator(),...extra});
test('existing cloud test uses explicit credentials, polls outcomes and reads remote result reports',async t=>{
  const f=await fixture(t);let received;
  const service=createCloudProvisioner({}, {address:f.origin,token:'key','test-id':7},opts(f.origin,{onRemoteResults:r=>received=r}));
  await service.prepare();await service.startup();assert.equal(await service.check(),true);await service.shutdown();
  assert.deepEqual(received,{aggregate:[{label:'checkout'}],errors:[]});
  assert.ok(f.calls.every(c=>c.headers['x-api-key']==='key'));
  assert.equal(f.calls.some(c=>c.url.includes('terminate')),false);
  assert.throws(()=>createCloudProvisioner({hasLocalExecutions:true},{address:f.origin,token:'x','test-id':7},opts(f.origin)),/upload/);
});
test('remote threshold failure and interruption propagate, with cleanup',async t=>{
  const f=await fixture(t);f.fail();
  const service=createCloudProvisioner({}, {address:f.origin,token:'key','test-id':7},opts(f.origin,{onRemoteResults:()=>{}}));
  await service.prepare();await service.startup();await assert.rejects(service.check(),/threshold/);await service.shutdown();
  const g=await fixture(t);g.waiting();const running=createCloudProvisioner({}, {address:g.origin,token:'key','test-id':7},opts(g.origin,{onRemoteResults:()=>{}}));
  await running.prepare();await running.startup();assert.equal(await running.check(),false);await running.shutdown();assert.ok(g.calls.some(c=>c.url==='/api/v4/masters/9/terminate'));
});
test('external reporting sends real aggregate and finalizes an anonymous session',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.add({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'checkout',sampleKind:'transaction',outcome:'passed',elapsedMs:100,bytes:12,latencyMs:90,concurrency:1,partitionId:'runner-1',responseCode:'200'});
  results.add({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'checkout',sampleKind:'transaction',outcome:'failed_assertion',elapsedMs:300,bytes:18,latencyMs:250,concurrency:1,partitionId:'runner-1',responseCode:'200',error:{code:'200',message:'assertion failed'}});
  const reporter=createExternalReporter({}, {address:f.origin,'data-address':f.origin},opts(f.origin,{results}));
  await reporter.flush(); await reporter.flush();
  const start=f.calls.find(c=>c.url==='/api/v4/sessions');assert.deepEqual(start.body,{concurrency:1,duration:1});
  const submit=f.calls.find(c=>c.url.startsWith('/submit.php'));assert.equal(submit.body.final,true);assert.equal(submit.body.labels.find(x=>x.name==='checkout').summary.avg,200);
  assert.equal(submit.body.labels.find(x=>x.name==='checkout').assertions[0].failureMessage,'assertion failed');
  assert.ok(f.calls.some(c=>c.url==='/api/v4/sessions/3/terminate-external'));
  assert.equal(f.calls.filter(c=>c.url.startsWith('/submit.php')).length,1);
});
test('unselected remote invocation is rejected without network',async t=>{
  const f=await fixture(t);assert.throws(()=>createCloudProvisioner({}, {address:f.origin,token:'x','test-id':7},opts(f.origin,{explicitHosted:false})),/explicit/);assert.equal(f.calls.length,0);
});


test('authenticated external reporting uses configured test and basic token',async t=>{
  const f=await fixture(t), results=new ResultAggregator();
  results.add({timestampMs:1000,scenarioId:'scn-0000000001',executor:'fixture',label:'checkout',sampleKind:'transaction',outcome:'passed',elapsedMs:100,bytes:12,latencyMs:90,concurrency:1,partitionId:'runner-1',responseCode:'200'});
  const reporter=createExternalReporter({'test-id':7}, {address:f.origin,'data-address':f.origin,token:'id:secret'},opts(f.origin,{results}));
  await reporter.flush();
  const start=f.calls.find(c=>c.url==='/api/v4/tests/7/start-external');assert.equal(start.headers.authorization,`Basic ${Buffer.from('id:secret').toString('base64')}`);
  assert.ok(f.calls.some(c=>c.url==='/api/v4/sessions/3/stop'));
});
