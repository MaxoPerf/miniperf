// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compilePlan} from '../dist/plan.js';
import {ResultAggregator} from '../dist/results.js';
import {createBuiltinReporter} from '../dist/services.js';
import {commandSource} from '../dist/services/command-source.js';
import {createMaxoPerfCloudProvisioner,createMaxoPerfReporter,hostedSettings} from '../dist/services/maxoperf-provider.js';
import {createMonitoringService} from '../dist/services/monitoring.js';

for(const name of ['API_KEY','API_URL','CONSOLE_URL','ACCOUNT_ID','PROJECT_ID','WORKSPACE_ID'])delete process.env['MAXOPERF_'+name];
Object.assign(process.env,{UNIT_USER:'reader',UNIT_PASSWORD:'pass',UNIT_KEY:'key-1',UNIT_QUERY:'query-1'});
const context=()=>({signal:new AbortController().signal,reportFailure(error){throw error;}});
async function folder(t) {
  const dir=await mkdtemp(join(tmpdir(),'service-keys-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

/** What one monitoring entry reads, and why it reads nothing. */
async function monitor(kind,entry) {
  const values=[],gaps=[];
  const service=createMonitoringService({module:'monitoring',[kind]:[{label:'x',metric:'lag',interval:'1h',...entry}]},
    {artifactsDir:tmpdir(),monitorPermissions:[kind],onMonitoring:row=>{values.push(row.value);},onMonitoringGap:(source,metric,reason)=>gaps.push(reason)});
  await service.prepare(context());
  await service.startup(context());
  await service.check(context());
  await service.shutdown(context());
  return {values,gaps};
}

const endpoint='https://metrics.test';
const vector=(value,age=0)=>({status:'success',data:{resultType:'vector',result:[{metric:{},value:[Math.floor(Date.now()/1000)-age,String(value)]}]}});
const basic='Basic '+Buffer.from('reader:pass').toString('base64');
const influx={query:{measurement:'queue',field:'lag'}};
const search={index:'shop',aggregation:'max',field:'lag'};
const elastic=aggregations=>({timed_out:false,_shards:{total:1,successful:1,failed:0},hits:{total:{value:3,relation:'eq'}},aggregations});
const bucket=(key,value)=>({key,doc_count:1,latest:{value:Date.now()},sample:{value}});
const regions={sum_other_doc_count:0,doc_count_error_upper_bound:0,buckets:[bucket('eu',3),bucket('us',4),bucket('ap',5)]};

// Each row: source, its settings, the answer of the backend, the value that MiniPerf reads and what it asked for.
// feature: workloadKeys/prometheus workloadKeys/mimir workloadKeys/loki workloadKeys/influxdb workloadKeys/elasticsearch workloadKeys/datadog workloadKeys/dynatrace workloadKeys/new-relic
// feature: workloadKeys/token-env workloadKeys/username-env workloadKeys/password-env workloadKeys/api-key-env workloadKeys/query-key-env workloadKeys/time-field workloadKeys/group-by workloadKeys/entity-selector workloadKeys/account-id
for(const [name,kind,entry,answer,value,asked] of [
  ['prometheus with token-env','prometheus',{query:'lag','token-env':'UNIT_KEY'},()=>vector(11),11,
    ({url,headers})=>[[url.pathname,'/api/v1/query'],[headers.get('authorization'),'Bearer key-1']]],
  ['mimir','mimir',{query:'lag'},()=>vector(12),12,({url})=>[[url.pathname,'/prometheus/api/v1/query']]],
  ['loki','loki',{query:'lag'},()=>vector(13),13,({url})=>[[url.pathname,'/loki/api/v1/query']]],
  ['influxdb 1 with username-env and password-env','influxdb',{...influx,version:1,dialect:'influxql',database:'shop','username-env':'UNIT_USER','password-env':'UNIT_PASSWORD'},
    ()=>({results:[{series:[{name:'queue',columns:['time','sample'],values:[[Date.now(),14]]}]}]}),14,({url,headers})=>[[url.pathname,'/query'],[headers.get('authorization'),basic]]],
  ['influxdb 2 with token-env','influxdb',{...influx,version:2,dialect:'flux',org:'shop',bucket:'live','token-env':'UNIT_KEY'},()=>({}),undefined,
    ({url,headers})=>[[url.pathname,'/api/v2/query'],[headers.get('authorization'),'Token key-1']]],
  ['elasticsearch with api-key-env and time-field','elasticsearch',{...search,'api-key-env':'UNIT_KEY','time-field':'seen_at'},()=>elastic(bucket('all',6)),6,
    ({url,headers,body})=>[[url.pathname,'/shop/_search'],[headers.get('authorization'),'ApiKey key-1'],
      [Object.keys(body.query.bool.filter[0].range).join(),'seen_at'],[body.aggs.latest.max.field,'seen_at']]],
  ['elasticsearch with group-by','elasticsearch',{...search,'group-by':'region',reducer:'sum'},()=>elastic({groups:regions}),12,
    ({body})=>[[body.aggs.groups.terms.field,'region']]],
  ['datadog with api-key-env and query-key-env','datadog',{query:'max:lag{*}','api-key-env':'UNIT_KEY','query-key-env':'UNIT_QUERY'},
    ()=>({status:'ok',series:[{scope:'*',pointlist:[[Date.now()-1000,21]]}]}),21,
    ({url,headers})=>[[url.pathname,'/api/v1/query'],[headers.get('dd-api-key'),'key-1'],[headers.get('dd-application-key'),'query-1']]],
  ['dynatrace with entity-selector','dynatrace',{query:'cpu','query-key-env':'UNIT_QUERY','entity-selector':'type(HOST)'},
    ()=>({result:[{metricId:'cpu',data:[{dimensionMap:{},timestamps:[Date.now()-1000],values:[22]}]}]}),22,
    ({url,headers})=>[[url.pathname,'/api/v2/metrics/query'],[headers.get('authorization'),'Api-Token query-1'],[url.searchParams.get('entitySelector'),'type(HOST)']]],
  ['new-relic with account-id','new-relic',{query:'SELECT max(lag) FROM Metric','query-key-env':'UNIT_QUERY','account-id':42},
    ()=>({data:{actor:{account:{nrql:{results:[{beginTimeSeconds:Math.floor(Date.now()/1000)-60,lag:23}]}}}}}),23,
    ({url,headers,body})=>[[url.pathname,'/graphql'],[headers.get('api-key'),'query-1'],[body.variables.accountId,42]]],
])test('monitoring reads '+name,async t=>{
  const requests=[];
  t.mock.method(globalThis,'fetch',async(url,{headers,body}={})=>{
    requests.push({url:new URL(url),headers:new Headers(headers),body:body&&JSON.parse(body)});
    return Response.json(answer());
  });
  const {values}=await monitor(kind,{endpoint,...entry});
  assert.deepEqual(values,value===undefined?[]:[value]);
  assert.equal(requests.length,1);
  for(const [actual,expected] of asked(requests[0]))assert.equal(actual,expected);
});

// feature: workloadKeys/max-age
test('max-age decides how old a measurement may be',async t=>{
  t.mock.method(globalThis,'fetch',async()=>Response.json(vector(5,30)));
  const read=entry=>monitor('prometheus',{endpoint,query:'lag',...entry});
  assert.deepEqual(await read({}),{values:[5],gaps:[]});
  assert.deepEqual(await read({'max-age':'10s'}),{values:[],gaps:['stale']});
  await assert.rejects(read({'max-age':'10ms'}),/max-age requires whole seconds/);
});

// feature: workloadKeys/server-agent
test('server-agent takes an agent with its metrics and refuses an incomplete one',()=>{
  const create=(section,entry)=>createMonitoringService({[section]:[{address:'agent.test:4445',metrics:['lag'],...entry}]},{artifactsDir:tmpdir(),onMonitoring(){}});
  assert.equal(typeof create('server-agent',{}).startup,'function');
  assert.throws(()=>create('server-agent',{address:'agent.test:0'}),/Invalid ServerAgent TCP port/);
  assert.throws(()=>create('server-agent',{metrics:[]}),/ServerAgent requires a nonempty list of single-field metric names/);
  assert.throws(()=>create('serverAgent',{}),/serverAgent/);
});

// feature: workloadKeys/ssh workloadKeys/known-hosts
test('ssh needs a permission, a host and a file of known host keys',{skip:process.platform==='win32'},async t=>{
  const dir=await folder(t),identity=join(dir,'identity');
  await writeFile(identity,'');
  const entry={host:'shop.test',user:'reader',identity,command:['/usr/bin/uptime'],'known-hosts':join(dir,'absent')};
  const create=(change,monitorPermissions=['ssh'])=>createMonitoringService({ssh:[{label:'x',metric:'lag',...entry,...change}]},{artifactsDir:dir,monitorPermissions,onMonitoring(){}});
  assert.equal(typeof create({}).startup,'function');
  assert.throws(()=>create({},[]),/--allow-monitor ssh/);
  assert.throws(()=>create({host:'a;b'}),/Invalid SSH host/);
  for(const file of ['keys',undefined])assert.throws(()=>create({'known-hosts':file}),/SSH monitoring requires absolute local key paths/);
  assert.throws(()=>create({knownHosts:'/keys'}),/Specify knownHosts only once/);
  // Without the file nothing connects.
  await assert.rejects(commandSource('ssh',entry)(AbortSignal.timeout(5000)),/SSH monitoring host keys or credentials unavailable/);
});

// feature: workloadKeys/failed-labels workloadKeys/dump-csv workloadKeys/print-stacktrace
test('final-stats options list failed labels, write totals and hide traces',async t=>{
  const projectDir=await folder(t),results=new ResultAggregator();
  for(const [label,outcome] of [['cart','passed'],['pay','passed'],['pay','failed_error_code']])
    results.add({timestampMs:1000,scenarioId:'shop',executor:'fixture',label,sampleKind:'transaction',outcome,elapsedMs:100,...(outcome!=='passed'&&{error:{code:'503',message:'offline'}})});
  const report=async(spec,cases=[])=>{
    const lines=[],reporter=createBuiltinReporter('final-stats',spec,{results,projectDir,artifactsDir:projectDir,functionalMode:cases.length>0,output:line=>lines.push(line)});
    for(const item of cases)reporter.onSample(item);
    await reporter.flush();
    return lines.join('\n');
  };
  assert.doesNotMatch(await report({}),/failed samples/);
  assert.match(await report({'failed-labels':true}),/^1 failed samples: pay$/m);
  await report({'dump-csv':'totals.csv'});
  const rows=(await readFile(join(projectDir,'totals.csv'),'utf8')).trim().split('\n').map(line=>line.split(',').slice(0,4).join());
  assert.deepEqual(rows,['label,throughput,succ,fail',',3,2,1','cart,1,1,0','pay,2,1,1']);
  const cases=[{kind:'functional-case',label:'pays',status:'failed',message:'no money',stacktrace:'at line 9'}];
  assert.match(await report({'report-tests':'all'},cases),/pays - FAILED\nStacktrace:\nat line 9/);
  assert.doesNotMatch(await report({'report-tests':'all','print-stacktrace':false},cases),/Stacktrace|line 9/);
});

const token='mpak_unit',saved='tst-0000000001',other='tst-0000000002',run='run-0000000001';
/** Prepares and launches a cloud run with `modules.cloud` settings, against a platform that answers in memory. */
async function cloud(t,settings) {
  const calls=[],output=[],projectDir=await folder(t);
  await writeFile(join(projectDir,'load.js'),'export default function () {}\n');
  const config={execution:[{executor:'k6',scenario:{script:'load.js'}}]};
  t.mock.method(globalThis,'fetch',async(url,{method='GET',body}={})=>{
    const {pathname}=new URL(url),key=method+' '+pathname;
    if(method==='PUT')return new Response(null);
    calls.push([key,body&&JSON.parse(body)]);
    if(pathname.endsWith('/initiate-upload'))return Response.json({fileId:'file-new',uploadUrl:'https://files.test/new'});
    return Response.json({
      'GET /v1/projects':{projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-0000000001'}]},
      'GET /v1/execution-locations':{managed:{providers:[{id:'aws',regions:[{id:'us-east-1'},{id:'eu-west-1'}]}]},byoc:{}},
      'GET /v1/tests':{tests:[{id:saved,name:'Saved'}]},['GET /v1/tests/'+saved]:{name:'Saved'},['GET /v1/tests/'+other]:{name:'Other'},
      ['GET /v1/tests/'+saved+'/files']:{files:[{fileId:'file-old',filename:'old.csv'}]},['GET /v1/tests/'+other+'/files']:{files:[]},
      'POST /v1/runs':{runId:run},['POST /v1/runs/'+run+'/share']:{url:'https://app.test/share'},
    }[key]??{});
  });
  const modules={cloud:{token,account:'acn-0000000001',project:'Shop',test:'Saved',...settings}};
  const provisioner=createMaxoPerfCloudProvisioner(hostedSettings(modules,['cloud']),{workload:{config,plan:compilePlan(config),projectDir},source:'cloud',
    hasLocalExecutions:true,output:line=>output.push(line),onRemoteResults(){}});
  await provisioner.prepare(context());
  await provisioner.startup?.();
  return {output:output.join('\n'),writes:calls.filter(([key])=>!key.startsWith('GET ')).map(([key])=>key),sent:name=>calls.find(([key])=>key===name)?.[1]};
}
const launched='POST /v1/runs',patched='PATCH /v1/tests/'+saved,removed='DELETE /v1/tests/'+saved+'/files/file-old',shared='POST /v1/runs/'+run+'/share';

// feature: workloadKeys/default-location workloadKeys/test-id workloadKeys/launch-existing-test workloadKeys/delete-test-files workloadKeys/public-report
// feature: workloadKeys/prepare-only workloadKeys/dump-locations workloadKeys/data-address workloadKeys/test-type
for(const [name,settings,check] of [
  ['its defaults',{},({sent,writes,output})=>{
    assert.deepEqual(sent(patched).locationPlan.rows.map(row=>row.region),['us-east-1']);
    assert.deepEqual(sent(launched),{testId:saved});
    assert.ok(writes.includes(removed));
    assert.ok(!writes.includes(shared));
    assert.doesNotMatch(output,/no effect/);
  }],
  ['default-location',{'default-location':'eu-west-1'},({sent})=>assert.deepEqual(sent(patched).locationPlan.rows.map(row=>row.region),['eu-west-1'])],
  ['test-id',{'test-id':other},({sent})=>assert.deepEqual(sent(launched),{testId:other})],
  ['launch-existing-test',{'launch-existing-test':true},({writes})=>assert.deepEqual(writes,[launched])],
  ['delete-test-files',{'delete-test-files':false},({writes})=>{assert.ok(!writes.includes(removed));assert.ok(writes.includes(launched));}],
  ['public-report',{'public-report':true},({sent})=>assert.deepEqual(sent(shared),{expiry:'1month'})],
  ['publicReport in its other spelling',{publicReport:true},({sent})=>assert.deepEqual(sent(shared),{expiry:'1month'})],
  ['prepare-only',{'prepare-only':true},({writes,output})=>{assert.deepEqual(writes,[]);assert.match(output,/Cloud preflight: .*project prj-0000000001, test tst-0000000001/);}],
  ['dump-locations',{'dump-locations':true},({writes,output})=>{assert.deepEqual(writes,[]);assert.match(output,/aws:us-east-1[\s\S]*aws:eu-west-1/);}],
  ['data-address',{'data-address':'https://data.test'},({sent,output})=>{assert.match(output,/data-address has no effect/);assert.ok(sent(launched));}],
  ['test-type',{'test-type':'http'},({sent,output})=>{assert.match(output,/test-type has no effect/);assert.ok(sent(launched));}],
])test('a cloud run follows '+name,async t=>check(await cloud(t,settings)));

// An existing section under another name counts only when MiniPerf knows each of its settings.
// feature: workloadKeys/cloud-mode workloadKeys/dedicated-ips workloadKeys/send-report-email workloadKeys/session-id workloadKeys/master-id workloadKeys/calibration-id workloadKeys/calibration-step-id
test('settings that would change the remote run are found in an existing section and refused',()=>{
  const create=key=>createMaxoPerfCloudProvisioner({token,...hostedSettings({hosted:{project:'Shop',[key]:'1'}},['cloud'])},{onRemoteResults(){}});
  assert.equal(typeof create('unknown-setting').prepare,'function');
  for(const key of ['cloud-mode','dedicated-ips','send-report-email','session-id','master-id','calibration-id','calibration-step-id'])
    assert.throws(()=>create(key),{message:`Setting ${key} is not supported with MaxoPerf. Remove it to continue.`},key);
});

// feature: workloadKeys/upload-artifacts
test('upload-artifacts says that only results are uploaded',()=>{
  const lines=settings=>{
    const output=[];
    createMaxoPerfReporter(settings,{token},{artifactsDir:tmpdir(),output:line=>output.push(line)});
    return output;
  };
  assert.deepEqual(lines({}),[]);
  assert.deepEqual(lines({'upload-artifacts':true}),['MaxoPerf: upload-artifacts is not supported; only results are uploaded, not local artifacts.']);
});
