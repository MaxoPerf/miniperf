import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {join,resolve} from 'node:path';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {Server} from 'socket.io';
import {ResultAggregator} from '../dist/results.js';
import {createExternalReporter} from '../dist/services/hosted.js';

const spec={module:'blazemeter','send-data':false,'session-id':'s7',signature:'fixture-private-signature','master-id':9,'calibration-id':'cal1','calibration-step-id':2};
async function peer(t,acknowledge=()=>({})) {
  const calls=[],batches=[],headers=[];
  const http=createServer((req,res)=>{calls.push(req.url);res.writeHead(404);res.end();});
  const io=new Server(http,{path:'/telemetry/api-ws',transports:['websocket']});
  for(const name of ['/v1/engine','/v1/engine-ch']) io.of(name).on('connection',socket=>{
    headers.push([name,socket.handshake.headers['x-bzm-session'],socket.handshake.headers['x-auth-token']]);
    socket.onAny((event,items,ack)=>{batches.push([event,items]);const result=acknowledge(event);if(result!==undefined)ack(result);});
  });
  http.listen(0,'127.0.0.1');await once(http,'listening');
  t.after(()=>new Promise(done=>io.close(done)));
  const address='http://127.0.0.1:'+http.address().port;
  return {calls,batches,headers,settings:{address,'data-address':address,'happysocks-address':address+'/telemetry','send-concurrency-metric':true}};
}
const opts=()=>({explicitHosted:true,results:new ResultAggregator()});
test('existing-session telemetry groups measured values in retained arrival order and sends only observed combined concurrency',async t=>{
  const p=await peer(t), options=opts();
  const reporter=createExternalReporter(spec,{...p.settings,'monitoring-buffer-limit':8,'happysocks-use-clickhouse':true},options);
  const a={scenarioId:'s',executor:'fixture',sampleKind:'transaction',elapsedMs:1,outcome:'passed'};
  for(const [ts,label,concurrency,partitionId] of [[5,'first',0,'p'],[9,'later',7,'p'],[9,'other',3,'q'],[10,'missing',null,null]]) {
    options.results.add({...a,timestampMs:ts*1000,label,...(concurrency!==null && {concurrency,partitionId})});
  }
  for(const [source,ts,metric,value] of [
    ['first',9,'cpu',99],['other',8,'cpu',11],['first',9.1239,'mem',0],['first',9.1239,'bytes-recv',21],
    ['first',9.1239,'Network-IO',22],['first',9.1239,'disk-read',65536],['first',9.1239,'conn-all',3],
    ['first',9.1239,'engine-loop',0.5],['first',9.1239,'disk-space',41]
  ]) reporter.recordMonitoring({source,ts,metric,value});
  await Promise.all([reporter.flush(),reporter.flush()]);
  assert.deepEqual(p.headers,[['/v1/engine-ch','s7',spec.signature]]);
  assert.deepEqual(p.calls,[]);
  const metadata={type:'engine-health',entityId:'s7',masterId:9,calibrationId:'cal1',calibrationStepId:2};
  assert.deepEqual(p.batches,[['metrics',[
    {timestamp:8000,metadata:{...metadata,source:'other'},values:{cpu:11}},
    {timestamp:9123,metadata:{...metadata,source:'first'},values:{mem:0,network_io:22,connections:3,busy_taurus:0.5,disk_space:41}}
  ]],['concurrency',[
    {timestamp:5000,concurrency:0,metadata:{sessionId:'s7',masterId:9}},
    {timestamp:9000,concurrency:10,metadata:{sessionId:'s7',masterId:9}}
  ]]]);
});
test('CLI monitors real local engine health and replays a native VU gauge into the existing session',async t=>{
  const p=await peer(t),dir=await mkdtemp(join(tmpdir(),'engine-telemetry-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'k6.csv'),[
    'metric_name,timestamp,metric_value,scenario,name,status,expected_response',
    'http_reqs,1710000010,1,workload,sample,200,true','http_req_duration,1710000010,12,workload,sample,200,true',
    'vus,1710000010,6,,,,','vus_max,1710000010,80,,,,'].join('\n'));
  const config={settings:{'artifacts-dir':'results','check-interval':'25ms',env:{BZA_SESSION_TOKEN:'$BZA_SESSION_TOKEN'}},execution:{executor:'external-results-loader',delay:'350ms',scenario:{'data-file':'k6.csv'}},
    services:[{module:'monitoring',local:[{label:'native-host',metrics:['mem','disk-space'],interval:'35ms'}]}],
    modules:{blazemeter:{...p.settings,generateFailedTransactions:true,'engine-metrics-send-interval':'50ms'}},reporting:[{...spec,signature:'${BZA_SESSION_TOKEN}'}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  const result=await promisify(execFile)(process.execPath,[resolve('dist/cli.js'),'-n','run.json'],{cwd:dir,timeout:20000,env:{...process.env,BZA_SESSION_TOKEN:spec.signature}});
  assert.ok(!JSON.stringify(result).includes(spec.signature));
  assert.deepEqual(p.headers,[['/v1/engine','s7',spec.signature]]);
  assert.deepEqual(p.calls,[]);
  const health=p.batches.filter(([event])=>event==='metrics');
  assert.ok(health.length>=2);
  assert.ok(health.flatMap(([,items])=>items).every(b=>b.metadata.source==='native-host' && Number.isSafeInteger(b.timestamp) &&
    Number.isFinite(b.values.mem) && Number.isFinite(b.values.disk_space) && Object.keys(b.values).length===2));
  assert.deepEqual(p.batches.filter(([e])=>e==='concurrency'),[['concurrency',[{timestamp:1710000010000,concurrency:6,metadata:{sessionId:'s7',masterId:9}}]]]);
  assert.equal(JSON.parse(await readFile(join(dir,'results','failed_transactions.json'),'utf8')).reportInfo.sessionId,'s7');
  for(const f of await readdir(join(dir,'results'))) if(/\.(json|yml|log)$/.test(f)) assert.ok(!(await readFile(join(dir,'results',f),'utf8')).includes(spec.signature),f);
});
test('invalid configuration and negative or missing acknowledgements never start or stop a session',async t=>{
  for(const response of [{error:'secret-response'},undefined]) {
    const p=await peer(t,()=>response),config={...p.settings,'happysocks-request-timeout':'80ms'};
    for(const bad of [{...spec,'send-data':true},{...spec,signature:''}]) assert.throws(()=>createExternalReporter(bad,config,opts()));
    const reporter=createExternalReporter(spec,config,opts());
    reporter.recordMonitoring({source:'local',metric:'cpu',ts:3,value:10});
    await assert.rejects(reporter.flush(),/Engine metrics (peer rejected batch|acknowledgement unavailable)/);
    await assert.rejects(reporter.flush());
    assert.equal(p.batches.length,1);assert.deepEqual(p.calls,[]);
  }
});
test('finalized seconds span bounded concurrency batches without dropping earlier measurements',async t=>{
  const p=await peer(t),options=opts();
  const reporter=createExternalReporter({...spec,'master-id':undefined},{...p.settings,'monitoring-buffer-limit':2},options);
  for(const ts of [7,3,5,4,6]) options.results.add({timestampMs:ts*1000,scenarioId:'s',executor:'fixture',sampleKind:'transaction',label:'txn',elapsedMs:1,outcome:'passed',concurrency:ts,partitionId:'worker'});
  await reporter.flush();
  assert.deepEqual(p.batches.map(([name,items])=>[name,items.map(x=>[x.timestamp,x.concurrency,x.metadata.masterId])]),[
    ['concurrency',[[3000,3,null],[4000,4,null]]],['concurrency',[[5000,5,null],[6000,6,null]]],['concurrency',[[7000,7,null]]]]);
});
