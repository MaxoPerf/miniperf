// tier: e2e
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,writeFile,rm,rename,symlink,truncate,link,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {MockAgent,getGlobalDispatcher,setGlobalDispatcher} from 'undici';
import {executeProject} from '../dist/journey/engine.js';
import {runJourney} from '../dist/index.js';
import {parseProject} from '../dist/journey/project.js';
import {LdjsonWriter} from '../dist/ldjson.js';
import {externalReport} from '../dist/journey/local-report.js';
import {collectEvidence} from '../dist/services/maxoperf-reports.js';
import {validate} from '../dist/schemas/index.js';
import {K6Results} from '../dist/executors/load/k6-results.js';
import {jmeterObservationMetrics} from '../dist/executors/load/jmeter-xml.js';

const lines=rows=>rows.map(row=>JSON.stringify(row)+'\n').join('');
async function fixture(t,fail=false) {
  const root=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'results');
  const kpi=join(directory,'maxoperf-kpis.ldjson');
  const errors=join(directory,'maxoperf-errors.ldjson');
  const plan=parseProject(`
scenarios:
  private-scenario:
    steps:
      - transaction: "Authorization: private-value"
        steps:
          - assert: true
          - label: https://example.invalid/private-path
            request:
              url: https://example.invalid/test
              headers: {Authorization: private-header}
              status: 200
      - transaction: other
        steps:
          - assert: true
`,join(root,'test.yaml'));
  const mock=new MockAgent();
  mock.disableNetConnect();
  mock.get('https://example.invalid').intercept({path:'/test'}).reply(fail?400:200,'private-body');
  const previous=getGlobalDispatcher();
  setGlobalDispatcher(mock);
  try {
    const run=executeProject(plan,{directory,signal:new AbortController().signal});
    if(fail) await assert.rejects(run,/HTTP assertion failed/);
    else await run;
    mock.assertNoPendingInterceptors();
  } finally {setGlobalDispatcher(previous);await mock.close();}
  const rows=(await readFile(kpi,'utf8')).trimEnd().split('\n').map(s=>JSON.parse(s));
  return {root,directory,kpi,errors,rows};
}

test('local runner report counts each population once and omits labels, headers and artifacts',async t=>{
  const {directory,kpi,rows}=await fixture(t);
  await writeFile(join(directory,'run.ai.ldjson'),'private-model-response');
  await writeFile(join(directory,'screenshot.png'),'private-image');
  const report=await externalReport(directory);
  assert.equal(report.schemaVersion,1);
  assert.ok(!('executor' in report));
  assert.equal(report.provenance,'external');
  assert.equal(report.trusted,false);
  const {contentSha256,...body}=report;
  assert.equal(contentSha256,createHash('sha256').update(JSON.stringify(body)).digest('hex'));
  assert.doesNotMatch(JSON.stringify(report),/private|Authorization|example\.invalid|https:/i);
  assert.deepEqual(validate('external-report','1.0.0',report),[]);
  assert.notDeepEqual(validate('external-report','1.0.0',{...report,schemaVersion:2}),[]);
  assert.notDeepEqual(validate('external-report','1.0.0',{...report,trusted:true}),[]);
  for(const [kind,count] of [['transaction',2],['step',3],['request',1]]) {
    assert.equal(report[kind].count,count);
    assert.equal(report[kind].passed,count);
    assert.equal(Object.values(report[kind].rtHist).reduce((a,b)=>a+b,0),count);
    assert.ok(report[kind].p95Ms>=0);
  }
  await writeFile(kpi,lines(rows.reverse()));
  assert.deepEqual(await externalReport(directory),report);
});

test('a run that called a tool still builds its report beside the tool receipts and wall times',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await writeFile(join(root,'tool.mjs'),'export async function note(){return {ok:true};}');
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({tools:{shop:{module:'./tool.mjs'}},execution:[{scenario:'cart',concurrency:1,iterations:1}],
    scenarios:{cart:{steps:[{transaction:'Shop',steps:[{call:'shop.note'}]}]}}}));
  const directory=join(root,'results');
  await runJourney(file,{trustTools:true,directory,signal:new AbortController().signal});
  assert.ok((await readdir(directory)).some(name=>name.endsWith('.tools.ldjson')),'the run wrote a tool receipt');
  for(const name of ['wall-times.ldjson','engine-metrics.ldjson']) await writeFile(join(directory,name),'{"private":1}\n');
  const report=await externalReport(directory);
  assert.deepEqual([report.transaction.count,report.step.count],[1,1]);
  assert.doesNotMatch(JSON.stringify(report),/private|shop\.note/);
  await writeFile(join(directory,'second-run.ldjson'),'{}\n');
  await assert.rejects(externalReport(directory),/exactly one local run/);
});

test('failed requests preserve classified failures without uploading error messages',async t=>{
  const {directory,errors}=await fixture(t,true);
  const report=await externalReport(directory);
  for(const kind of ['transaction','step','request']) assert.equal(report[kind].failedAssertion,1);
  assert.doesNotMatch(JSON.stringify(report),/Journey action failed|responseCode|responseMessage/);
  const text=await readFile(errors,'utf8');
  for(const invalid of ['',text+text,text.replaceAll('"responseCode":"400"','"responseCode":"401"'),text.replace('"sample_count":1','"sample_count":2')]) {
    await writeFile(errors,invalid);
    await assert.rejects(externalReport(directory));
  }
});

test('rejects duplicate, missing, inconsistent, forged, oversized and truncated evidence',async t=>{
  const {directory,kpi,rows}=await fixture(t);
  const first=rows[0];
  const replace=extra=>lines([{...first,...extra},...rows.slice(1)]);
  for(const invalid of ['',lines(rows).trimEnd(),'invalid private-value\n',lines(rows)+lines([first]),
    lines(rows.slice(1)),lines(rows.filter(r=>r.label!=='COMBINED')),
    lines(rows).replace('{','{"executor":"journey",'),
    lines(rows).replace('"rt_hist":{','"rt_hist":{"__proto__":1,'),
    lines(rows.filter(r=>r.sample_kind!=='step')),
    replace({count:0}),replace({sum_rt_ms:-1}),replace({rt_hist:{'0':999}}),
    replace({label:'private-fake'}),replace({runner_id:'managed'}),replace({executor:'other'}),
    replace({rt_hist:{'01':1}}),replace({label:'x'.repeat(70000)})]) {
    await writeFile(kpi,invalid);
    await assert.rejects(externalReport(directory),e=>!e.message.includes('private'));
  }
  await truncate(kpi,32*1024*1024);
  await assert.rejects(externalReport(directory));
});

test('rejects symlinks, hardlinks, and multiple runs in a directory',async t=>{
  const {directory,root,kpi,rows}=await fixture(t);
  const named=join(directory,'maxoperf-kpis.1.ldjson');
  await writeFile(named,lines(rows));
  await assert.rejects(externalReport(directory));
  await rm(named);
  const alias=join(root,'alias');
  await symlink(directory,alias,'dir');
  await assert.rejects(externalReport(alias));
  const other=join(root,'other');
  await rename(kpi,other);
  await symlink(other,kpi);
  await assert.rejects(externalReport(directory));
  await rm(kpi);
  await link(other,kpi);
  await assert.rejects(externalReport(directory));
});

test('saved writer preserves HDR bins, mixed outcomes and a literal COMBINED population',async t=>{
  const directory=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  const base={scenarioId:'svc',scenarioRef:'svc',executor:'journey',sampleKind:'transaction',
    label:'COMBINED',timestampMs:1000,outcome:'passed'};
  try {
    await writer.add({...base,elapsedMs:1310});
    await writer.add({...base,elapsedMs:2048});
    await writer.add({...base,elapsedMs:2050,outcome:'failed_error_code',
      error:{code:'STEP_FAILED',message:'private-failure'}});
    await writer.add({...base,timestampMs:2000,elapsedMs:1001});
  } finally {await writer.finalize();}
  const report=await externalReport(directory);
  assert.deepEqual(report.transaction,{count:4,passed:3,failedAssertion:0,failedErrorCode:1,
    rtHist:{1001:1,1310:1,2049:1,2051:1},p95Ms:2051,p99Ms:2051});
  assert.equal(report.buckets.length,3);
  assert.equal(report.step.p95Ms,null);
  assert.equal(report.request.p99Ms,null);
  assert.doesNotMatch(JSON.stringify(report),/private-failure|STEP_FAILED/);
});

test('recorded checkout JTL projects its HTTP 200 assertion failure exactly once as untrusted v2',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'results');
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const project=fileURLToPath(new URL('../examples/performance/checkout/run.yml',import.meta.url));
  const exec=promisify(execFile);
  await assert.rejects(exec(process.execPath,[cli,'-n','-o','settings.artifacts-dir='+directory,project],{cwd:root}),
    error=>error.code===3&&/Failed: fail>0/.test(error.stdout+error.stderr));
  const report=await externalReport(directory);
  assert.equal(report.schemaVersion,2);
  assert.equal(report.provenance,'external');
  assert.equal(report.executor,'external-results-loader');
  assert.equal(report.trusted,false);
  assert.deepEqual(report.transaction,{count:20,passed:19,failedAssertion:1,failedErrorCode:0,
    rtHist:{10:6,11:9,12:2,13:1,44:1,186:1},p95Ms:44,p99Ms:186});
  assert.equal(report.step.count,0);
  assert.equal(report.request.count,0);
  assert.deepEqual(report.buckets.map(b=>[b.timestamp,b.outcome,b.count,b.sumRtMs]),[
    [1796960462,'passed',15,198],[1796960463,'failed_assertion',1,186],[1796960463,'passed',4,42],
  ]);
  assert.doesNotMatch(JSON.stringify(report),/checkout|ready|responseMessage|responseCode/i);
  assert.equal(report.contentSha256,'942aaf3c40d64ebdf06ee20c294b5873c51f7cc1ab8f8d820708542c6dae94a9');
  const {stdout}=await exec(process.execPath,[cli,'project','report',directory,'--json'],{cwd:root});
  assert.deepEqual(JSON.parse(stdout),report);
  const kpi=join(directory,'maxoperf-kpis.ldjson');
  const errors=join(directory,'maxoperf-errors.ldjson');
  const rows=(await readFile(kpi,'utf8')).trimEnd().split('\n').map(JSON.parse);
  const original=await readFile(errors,'utf8');
  await writeFile(kpi,lines(rows.reverse()));
  assert.deepEqual(await externalReport(directory),report);
  for(const text of ['',original.replace('external-results-loader','journey'),original.replace('"200"','"404"')]){
    await writeFile(errors,text);
    await assert.rejects(externalReport(directory));
  }
  await writeFile(errors,original);
  for(const change of [{executor:'journey'},{scenario_ref:'elsewhere'},{runner_id:'fake'},{outcome:'unclassified'}]){
    await writeFile(kpi,lines([{...rows[0],...change},...rows.slice(1)]));
    await assert.rejects(externalReport(directory));
  }
});

test('a refused row names its field and row number, never a value',async t=>{
  const {directory,kpi,rows}=await fixture(t);
  const all=rows.findIndex(row=>row.outcome==='all');
  await writeFile(kpi,lines(rows.map((row,at)=>at===all?{...row,executor:'private-engine'}:row)));
  await assert.rejects(externalReport(directory),e=>/unexpected evidence schema at row \d+: executor invalid_value/.test(e.message)&&!e.message.includes('private'));
  await writeFile(kpi,lines(rows.map((row,at)=>{if(at!==all)return row;const {succ,fail,...rest}=row;return rest;})));
  await assert.rejects(externalReport(directory),/samples without a pass or fail outcome/);
});

async function saved(t,samples,executor='external-results-loader'){
  const directory=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    for(const sample of samples)await writer.add({scenarioId:'cart',scenarioRef:'cart',executor,
      sampleKind:'request',label:'private-route',timestampMs:1000,elapsedMs:10,outcome:'passed',...sample});
  } finally {await writer.finalize();}
  const kpi=join(directory,'maxoperf-kpis.ldjson');
  const rows=(await readFile(kpi,'utf8')).trimEnd().split('\n').map(JSON.parse);
  return {directory,kpi,rows};
}

test('normalized native HTTP drivers retain measured requests under their own v3 provenance',async t=>{
  for(const executor of ['k6','jmeter','locust','gatling']){
    const samples=[0.25,2.5,3.5,4.125].map((elapsedMs,i)=>({
      elapsedMs,label:'cart',stepLabel:'private-route',
      ...(i===3&&{outcome:'failed_error_code',error:{code:'503',message:'private-failure'}}),
    }));
    const {directory,kpi,rows}=await saved(t,samples,executor);
    const report=await externalReport(directory);
    assert.equal(report.schemaVersion,3);
    assert.equal(report.executor,executor);
    assert.equal(report.trusted,false);
    assert.equal(report.provenance,'external');
    assert.equal(report.transaction.count,0);
    assert.equal(report.step.count,0);
    assert.deepEqual(report.request,{count:4,passed:3,failedAssertion:0,failedErrorCode:1,
      rtHist:{0:1,2:1,4:2},p95Ms:4,p99Ms:4});
    assert.deepEqual(report.buckets.map(b=>[b.kind,b.sumRtMs]),[['request',4.125],['request',6.25]]);
    if(executor==='k6')assert.equal(report.contentSha256,'b117b6935c6528e65ce268c4b2fa9ab791dff8d4ad04251ab26f4b7149080736');
    assert.doesNotMatch(JSON.stringify(report),/private|cart|503/);
    await writeFile(kpi,lines(rows.filter(row=>row.label==='COMBINED')));
    await assert.rejects(externalReport(directory));
  }
});

test('a native run outside the request-only shape keeps its measurements in the loaded-results shape',async t=>{
  const normal={label:'cart',stepLabel:'step-1'};
  for(const change of [
    {label:'route'},{stepLabel:''},{stepLabel:'a'.repeat(129)},{bytes:333},
    {outcome:'failed_assertion',error:{code:'200',message:'private'}},
    {scenarioId:'other',scenarioRef:'other',label:'other'},{executor:'jmeter'},{executor:'pytest'},{executor:'remote-junit'},
  ]){
    const {directory}=await saved(t,[normal,{...normal,timestampMs:2000,...change}],'k6');
    const report=await externalReport(directory);
    assert.equal(report.schemaVersion,2,JSON.stringify(change));
    assert.equal(report.executor,'external-results-loader');
    assert.equal(report.request.count+report.transaction.count,2);
    assert.doesNotMatch(JSON.stringify(report),/private|route|cart/);
  }
  // Incomplete evidence is still refused.
  for(const change of [{sampleKind:'step'},{sampleKind:'transaction',stepLabel:''},{executor:'journey'}]){
    const {directory}=await saved(t,[normal,{...normal,timestampMs:2000,...change}],'k6');
    await assert.rejects(externalReport(directory),JSON.stringify(change));
  }
  const literal={...normal,label:'COMBINED',scenarioId:'COMBINED',scenarioRef:'COMBINED'};
  const {directory}=await saved(t,[literal,{...literal,stepLabel:'item.lookup'}],'k6');
  const report=await externalReport(directory);
  assert.equal(report.schemaVersion,3);
  assert.equal(report.request.count,2);
  assert.equal(new Set(report.buckets.map(row=>row.step)).size,2);
});

test('k6 and JMeter observations as their readers produce them upload as transactions',async t=>{
  const k6=new K6Results(),read=[];
  for(const [elapsed,tags] of [
    [12.345,{status:'200',expected_response:'true'}],
    [0.875,{status:'0',expected_response:'false',error:'private refused'}],
    [20.5,{status:'503',expected_response:'false'}],
  ])k6.json({type:'Point',metric:'http_req_duration',data:{time:'2026-01-01T00:00:01.000Z',value:elapsed,
    tags:{name:'private-route',scenario:'default',...tags}}},100);
  // Half milliseconds give a whole sum above the truncated bins.
  for(const elapsed of [7.5,7.5])k6.json({type:'Point',metric:'http_req_duration',data:{time:'2026-01-01T00:00:02.000Z',value:elapsed,
    tags:{name:'private-route',status:'200',expected_response:'true',scenario:'default'}}},100);
  await k6.flush(async row=>read.push(row),true);
  const jmeter=[[true,'200'],[false,'Non HTTP response code: java.net.ConnectException']].map(([passed,code])=>({
    label:'private-route',sampleKind:'transaction',timestampMs:1000,elapsedMs:15,outcome:passed?'passed':'failed_error_code',
    ...jmeterObservationMetrics({bytes:'100',Latency:'3',Connect:'1',allThreads:'2'},code,'partition'),
    ...(!passed&&{error:{code,message:'private refused'}}),
  }));
  for(const [executor,samples,failed] of [['k6',read,2],['jmeter',jmeter,1]]){
    const {directory}=await saved(t,samples.map(({kind,timestamp,...row})=>row),executor);
    const report=await externalReport(directory);
    assert.equal(report.schemaVersion,2);
    assert.equal(report.transaction.count,samples.length);
    assert.equal(report.transaction.failedErrorCode,failed);
    assert.deepEqual(validate('external-report','1.0.0',report),[]);
    assert.ok(report.buckets.every(bucket=>Number.isSafeInteger(bucket.sumRtMs)&&
      bucket.sumRtMs<=Object.entries(bucket.rtHist).reduce((sum,[ms,n])=>sum+ms*n,0)));
    assert.doesNotMatch(JSON.stringify(report),/private|refused|ConnectException/);
  }
});

test('standalone requests retain fractional totals and rounded histogram bins without synthetic parents',async t=>{
  const root=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const directory=join(root,'results');
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const input={kind:'request',label:'private-route',timestampMs:1000,users:1,size:9,status:200,code:'200',message:'',outcome:'passed'};
  await writeFile(join(root,'samples.jsonl'),lines([
    ...[0.25,2.5,3.5].map(elapsedMs=>({...input,elapsedMs})),
    {...input,elapsedMs:4.125,outcome:'failed_error_code',status:503,code:'503',message:'private-failure'},
  ]));
  await writeFile(join(root,'run.yml'),`execution:
  - executor: external-results-loader
    scenario: cart
    data-format: locust-requests
    data-file: samples.jsonl
scenarios:
  cart: {}
`);
  await promisify(execFile)(process.execPath,[cli,'-n','-o','settings.artifacts-dir='+directory,'run.yml'],{cwd:root});
  const kpi=join(directory,'maxoperf-kpis.ldjson');
  const rows=(await readFile(kpi,'utf8')).trimEnd().split('\n').map(JSON.parse);
  const report=await externalReport(directory);
  assert.equal(report.schemaVersion,2);
  assert.equal(report.contentSha256,'23a2ff34bc124f2b3725e45f081aa23de22db062ff6bd60a480eaeff69b80fa5');
  assert.equal(report.transaction.count,0);
  assert.equal(report.step.count,0);
  assert.deepEqual(report.request,{count:4,passed:3,failedAssertion:0,failedErrorCode:1,
    rtHist:{0:1,2:1,4:2},p95Ms:4,p99Ms:4});
  assert.deepEqual(report.buckets.map(b=>[b.kind,b.sumRtMs]),[['request',4.125],['request',6.25]]);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  for(const change of [{sum_rt_ms:0},{sumsq_rt_ms:0},{min_rt_ms:2},{max_rt_ms:3},{rt_hist:{0:4}}]){
    await writeFile(kpi,lines([{...rows[0],...change},...rows.slice(1)]));
    await assert.rejects(externalReport(directory));
  }
  const orphan=await saved(t,[{}],'journey');
  await assert.rejects(externalReport(orphan.directory));
});

test('native loader metric aliases, partition readings and rollups must agree before projection',async t=>{
  const metrics={bytes:142,latencyMs:4,connectMs:2,concurrency:1,partitionId:'private-id',scenarioRef:'private-ref'};
  const {directory,kpi,rows}=await saved(t,[{...metrics,sampleKind:'transaction'}]);
  const report=await externalReport(directory);
  assert.equal(report.transaction.count,1);
  assert.doesNotMatch(JSON.stringify(report),/private|concurrency|bytes|Latency|Connect/);
  for(const change of [{bytes:143},{avg_lt:0.002},{Connect:3},{grpThreads:2},{concurrency_partitions:[]},
    {concurrency_partitions:[{...rows[0].concurrency_partitions[0],timestamp_ms:3000}]},
    {concurrency_partitions:[{...rows[0].concurrency_partitions[0],extra:true}]}]){
    await writeFile(kpi,lines([{...rows[0],...change},...rows.slice(1)]));
    await assert.rejects(externalReport(directory));
  }
  // A steps test reports users, bytes and connect time on every tier, and latency on requests only.
  const journey=await saved(t,[{sampleKind:'transaction',bytes:142,connectMs:2,concurrency:1,partitionId:'p0'}],'journey');
  assert.equal((await externalReport(journey.directory)).transaction.count,1);
  const latency=await saved(t,[{sampleKind:'transaction',latencyMs:4}],'journey');
  await assert.rejects(externalReport(latency.directory));
});

test('request-only exception does not allow orphan steps or incomplete mixed populations',async t=>{
  const parent={sampleKind:'transaction'},step={sampleKind:'step',stepLabel:'action'},request={stepLabel:'action'};
  const complete=await saved(t,[parent,step,request]);
  const report=await externalReport(complete.directory);
  assert.deepEqual(report.buckets.map(b=>b.kind),['request','step','transaction']);
  for(const samples of [[step],[step,request],[parent,request],[parent,step,request,request],[parent,step,{stepLabel:'other'}]]){
    const {directory}=await saved(t,samples);
    await assert.rejects(externalReport(directory));
  }
});

test('an absent HTTP status is distinct from a missing response-code proof or an unknown outcome',async t=>{
  const {directory}=await saved(t,[{elapsedMs:0.125,outcome:'failed_error_code',error:{code:'',message:'private-failure'}}]);
  const report=await externalReport(directory);
  assert.equal(report.request.failedErrorCode,1);
  assert.equal(report.buckets[0].sumRtMs,0.125);
  assert.doesNotMatch(JSON.stringify(report),/private/);
  const unknown=await saved(t,[{outcome:'unclassified',failureObserved:true}]);
  await assert.rejects(externalReport(unknown.directory));
  const untimed=await saved(t,[{elapsedMs:null}]);
  await assert.rejects(externalReport(untimed.directory));
});

test('request histograms cannot shift p95 outside the observed moments or exceed a tie boundary',async t=>{
  const samples=[...Array(17).fill(0),10,20,100].map(elapsedMs=>({elapsedMs}));
  const {directory,kpi,rows}=await saved(t,samples);
  assert.equal((await externalReport(directory)).request.p95Ms,20);
  await writeFile(kpi,lines(rows.map(row=>({...row,rt_hist:{0:17,11:1,19:1,100:1}}))));
  await assert.rejects(externalReport(directory),/timing/);
  const tie=await saved(t,[{elapsedMs:10.5},{elapsedMs:10.5}]);
  await externalReport(tie.directory);
  await writeFile(tie.kpi,lines(tie.rows.map(row=>({...row,sum_rt_ms:row.sum_rt_ms+1e-10}))));
  await assert.rejects(externalReport(tie.directory),/timing/);
});

test('a run with more seconds than a report holds widens its time buckets and keeps its totals',async t=>{
  const samples=[];
  for(let second=0;second<3600;second++)for(let label=0;label<10;label++)
    samples.push({timestampMs:1000000+second*1000,label:'private-'+label,sampleKind:'transaction',elapsedMs:second%50,
      ...(second%9===0&&{outcome:'failed_error_code',error:{code:'503',message:'private'}})});
  samples.push(...samples.map(row=>({...row,outcome:'passed',error:undefined})));
  const {directory,rows}=await saved(t,samples);
  assert.ok(rows.length>50000);
  const report=await externalReport(directory);
  assert.ok(report.buckets.length<=50000);
  assert.equal(report.transaction.count,72000);
  assert.equal(report.buckets.reduce((sum,bucket)=>sum+bucket.count,0),72000);
  assert.ok(new Set(report.buckets.map(bucket=>bucket.timestamp)).size<3600);
});

// The receiver rule: unless a run holds only requests, every parent key needs a transaction bucket.
function accepted(report){
  const transactions=new Set(report.buckets.filter(b=>b.kind==='transaction').map(b=>b.transaction));
  assert.ok(report.buckets.every(b=>transactions.has(b.transaction)));
  const order=report.buckets.map(b=>[b.timestamp,[b.kind,b.transaction,b.step??'',b.outcome].join('/')]);
  for(let i=1;i<order.length;i++)assert.ok(order[i][0]>order[i-1][0]||order[i][0]===order[i-1][0]&&order[i][1]>order[i-1][1]);
  assert.deepEqual(validate('external-report','1.0.0',report),[]);
}

test('a run that mixes a transaction engine with a request engine uploads unparented requests as transactions',async t=>{
  const transaction={executor:'k6',sampleKind:'transaction',label:'checkout'};
  const request={executor:'vegeta',label:'cart',scenarioId:'other',scenarioRef:'other',stepLabel:'private-route'};
  for(const [name,requests,expected] of [
    ['step label',[request],1],
    ['no step label',[{...request,stepLabel:''}],1],
    ['same scenario and label as the transaction',[{executor:'vegeta',label:'checkout',stepLabel:'private-route'}],1],
    ['same scenario and label without step label',[{executor:'vegeta',label:'checkout'}],1],
    ['fractional and above the exact histogram range',[{...request,elapsedMs:4.125},{...request,elapsedMs:5000.5,timestampMs:2000}],2],
    ['several request names',[request,{...request,stepLabel:'private-other'}],2],
    ['failure',[{...request,outcome:'failed_error_code',error:{code:'503',message:'private'}}],1],
    ['two request engines sharing names',[request,{...request,executor:'ab'}],2],
    ['ungrouped request of the transaction engine',[{executor:'k6',label:'health'}],1],
  ]){
    const {directory}=await saved(t,[transaction,...requests],'k6');
    const report=await externalReport(directory);
    accepted(report);
    assert.equal(report.schemaVersion,2,name);
    assert.equal(report.transaction.count,1+expected,name);
    assert.equal(report.request.count,0,name);
    assert.equal(report.buckets.reduce((sum,b)=>sum+b.count,0),1+expected,name);
    assert.doesNotMatch(JSON.stringify(report),/private|cart|checkout/,name);
  }
  // Failure samples still find their bucket.
  const {directory}=await saved(t,[transaction,{...request,outcome:'failed_error_code',error:{code:'503',message:'refused'}}],'k6');
  const report=await externalReport(directory);
  assert.equal((await collectEvidence(directory,report)).length,1);
});

test('a request without an answer does not stop a report from being built',async t=>{
  const directory=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    const base={scenarioId:'svc',scenarioRef:'svc',executor:'journey',label:'home',timestampMs:1000,elapsedMs:10,bytes:0,connectMs:0};
    const refused={outcome:'failed_error_code',error:{code:'STEP_FAILED',message:'refused'}};
    for(const [result,latency] of [[{outcome:'passed'},{latencyMs:4}],[refused,{}]]) {
      await writer.add({...base,...result,sampleKind:'transaction'});
      await writer.add({...base,...result,sampleKind:'step',stepLabel:'open'});
      await writer.add({...base,...result,...latency,sampleKind:'request',stepLabel:'open'});
    }
  } finally {await writer.finalize();}
  assert.equal((await externalReport(directory)).request.count,2);
});

test('a slow answer beside fast refusals of the same second does not stop a report from being built',async t=>{
  const directory=await mkdtemp(join(process.cwd(),'.local-report-'));
  t.after(()=>rm(directory,{recursive:true,force:true}));
  const writer=await LdjsonWriter.create({directory,flushIntervalMs:0});
  try {
    const base={scenarioId:'svc',scenarioRef:'svc',executor:'journey',label:'home',timestampMs:1000,bytes:0,connectMs:0};
    const ok={outcome:'passed',elapsedMs:200}, refused={outcome:'failed_error_code',elapsedMs:2,error:{code:'STEP_FAILED',message:'refused'}};
    for(const [result,latency] of [[ok,{latencyMs:199}],[refused,{}],[refused,{}],[refused,{}]]) {
      await writer.add({...base,...result,sampleKind:'transaction'});
      await writer.add({...base,...result,sampleKind:'step',stepLabel:'open'});
      await writer.add({...base,...result,...latency,sampleKind:'request',stepLabel:'open'});
    }
  } finally {await writer.finalize();}
  assert.equal((await externalReport(directory)).request.count,4);
});

// Written by the version before rows carried latency_count and before a second kept its highest users reading.
for(const [name,second] of [['unanswered','one request got no answer'],['users','the users fell']])
  test('a report saved by an earlier version still opens when '+second,async()=>{
    const directory=fileURLToPath(new URL('fixtures/report-before-latency-count/'+name,import.meta.url));
    assert.equal((await externalReport(directory)).request.count,2);
  });
