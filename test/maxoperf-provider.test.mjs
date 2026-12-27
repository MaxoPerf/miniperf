// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm,realpath,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {parse} from 'yaml';

const cli=resolve('dist/cli.js');
const token='mpak_test_secretvalue';

/** In-memory stand-in for the public MaxoPerf API. */
async function platform(t,options={}) {
  const state={calls:[],tests:[],files:new Map(),uploads:new Map(),projects:[{id:'prj-0000000001',name:'Shop',workspaceId:'ws-0000000001'}],
    status:options.status??'passed',verdict:options.verdict??'passed',report:undefined,source:undefined};
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const raw=Buffer.concat(chunks).toString();
    let body;try{body=raw?JSON.parse(raw):undefined;}catch{body=raw;}
    const url=new URL(req.url,'http://x'),path=url.pathname,key=req.method+' '+path;
    state.calls.push({key,body,headers:req.headers});
    const send=(value,status=200)=>{res.statusCode=status;res.setHeader('content-type','application/json');res.end(JSON.stringify(value));};
    if(path.startsWith('/put/')) {state.uploads.set(path.split('/').at(-1),raw);state.uploads.set(path.slice(5),raw);return send({});}
    if(req.headers.authorization!=='Bearer '+token||(options.expireAfterLaunch&&state.runKeys)) return send({},401);
    if(key==='GET /v1/accounts') return send({accounts:[{id:'acn-0000000001',name:'Acme'}]});
    if(key==='GET /v1/workspaces') return send({workspaces:[{id:'ws-0000000001',name:'Main'}]});
    if(key==='GET /v1/projects') return send({projects:state.projects});
    if(key==='POST /v1/projects') {state.projects.push({id:'prj-0000000002',...body});return send({projectId:'prj-0000000002'},201);}
    if(key==='GET /v1/execution-locations') return send({managed:{providers:[{id:'aws',regions:[{id:'us-east-1'},{id:'eu-west-1'}]}]},byoc:{privateDatacenters:[{id:'pdc-0000000001',name:'Lab'}]}});
    // The real list names each test by `id`; only create returns `testId`.
    if(key==='GET /v1/tests') return send({tests:state.tests.map(({testId,...row})=>({id:testId,...row}))});
    if(key==='POST /v1/tests') {const testId='tst-'+String(state.tests.length+1).padStart(10,'0');state.tests.push({testId,...body});return send({testId},201);}
    const one=/^\/v1\/tests\/(tst-\d{10})(\/.*)?$/.exec(path);
    if(one) {
      const [,testId,rest='']=one,row=state.tests.find(item=>item.testId===testId);
      if(!rest&&req.method==='GET') return send(row??{},row?200:404);
      if(!rest&&req.method==='PATCH') {Object.assign(row,body);return send({});}
      if(rest==='/apm'&&req.method==='GET') return send({attachments:state.attachments??[]});
      if(rest==='/apm'&&req.method==='PUT') {state.attachments=body.attachments;return send({});}
      if(rest==='/files') return send({files:[...state.files.values()].filter(file=>file.testId===testId)});
      if(rest==='/files/initiate-upload') {
        const fileId='file-'+state.files.size;state.files.set(fileId,{testId,fileId,filename:body.filename,fileRole:body.fileRole,uploadState:'pending',sha256Hex:null});
        return send({fileId,uploadUrl:`http://127.0.0.1:${server.address().port}/put/${testId}/${body.filename}`});
      }
      const done=/^\/files\/([^/]+)\/complete-upload$/.exec(rest);
      if(done) {Object.assign(state.files.get(done[1]),{uploadState:'ready',sha256Hex:body.sha256Hex});return send({});}
    }
    if(key==='POST /v1/workspaces') {state.workspaces=[...(state.workspaces??[]),body.name];return send({workspaceId:'ws-0000000002'},201);}
    if(key==='POST /v1/runs') {
      (state.runKeys??=[]).push(req.headers['idempotency-key']);
      if(options.dropRunReply&&state.runKeys.length===1) return res.destroy();
      if(options.rejectRun) return send({},options.rejectRun);
      return send({runId:'run-0000000001',status:'queued'},201);
    }
    if(key==='POST /v1/runs/run-0000000001/share') return send({url:'https://app.example/share/run/abc'},201);
    if(key==='GET /v1/runs/run-0000000001'&&options.pollStatus) return send({},options.pollStatus);
    if(key==='GET /v1/runs/run-0000000001') return send({runId:'run-0000000001',status:state.status});
    if(key==='POST /v1/runs/run-0000000001/cancel') return send({},202);
    if(options.reportFaults&&/\/(executive-summary|dashboard\/errors)$/.test(path)&&!(state.faulted??=new Set()).has(path)) {state.faulted.add(path);return send({},options.reportFaults);}
    if(key==='GET /v1/runs/run-0000000001/executive-summary') return send({run:{durationMs:2000},criteria:{verdict:state.verdict},requestStats:[{label:'COMBINED',samples:4,errorCount:0,avgResponseMs:120,p90Ms:200,p95Ms:250}]});
    if(key==='GET /v1/runs/run-0000000001/dashboard/overview') return send({latencyBars:[{name:'p50',value:100}]});
    if(key==='GET /v1/runs/run-0000000001/dashboard/errors') return send({items:[]});
    const source=/^\/v1\/projects\/prj-0000000001\/miniperf\/([^/]+)(\/reports)?$/.exec(path);
    if(source&&!source[2]&&req.method==='GET') return state.source?send(state.source):send({},404);
    if(source&&!source[2]&&req.method==='PUT') {state.source={revision:body.payload.revision,sequence:1,payload:body.payload};return send({revision:body.payload.revision,digest:body.payload.revision,sequence:1});}
    if(source&&req.method==='PUT') {state.report=body;return send({revision:body.revision??'0'.repeat(64),digest:body.payload.contentSha256,sequence:1});}
    send({},404);
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>{server.closeAllConnections();server.close(done);}));
  state.origin=`http://127.0.0.1:${server.address().port}`;
  return state;
}
async function project(t,files) {
  const dir=await realpath(await mkdtemp(join(tmpdir(),'mp-provider-')));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [name,text] of Object.entries(files)) await writeFile(join(dir,name),text);
  return dir;
}
function miniperf(dir,args,env) {
  const clean={...process.env,HOME:dir,...env};
  for(const key of Object.keys(clean)) if(key.startsWith('MAXOPERF_')&&!Object.hasOwn(env,key)) delete clean[key];
  return new Promise(done=>{
    const child=spawn(process.execPath,[cli,...args],{cwd:dir,env:clean,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
    child.on('close',code=>done({code,output}));
  });
}
const env=f=>({MAXOPERF_API_URL:f.origin,MAXOPERF_API_KEY:token});
const workload=`
execution:
- executor: k6
  concurrency: {local: 2, cloud: 10}
  ramp-up: 30s
  hold-for: 2m
  locations: {us-east-1: 3, eu-west-1: 1}
  scenario: {script: load.js}
modules:
  cloud:
    test: Checkout
    project: Shop
    check-interval: 1ms
    public-report: true
    token: bzmid:bzmsecret
reporting:
- module: older-uploader
`;
const script='export default function () {}\n';

test('cloud provisioning uploads the workload, runs it and reads results from MaxoPerf',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':workload,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  const created=f.calls.find(c=>c.key==='POST /v1/tests').body;
  assert.equal(created.engineKind,'k6');
  assert.deepEqual(created.loadProfile,{virtualUsers:10,agentCount:2,rampUpSeconds:30,loadStopMode:'duration',durationSeconds:120});
  assert.deepEqual(created.locationPlan.rows,[{kind:'managed',cloudProvider:'aws',region:'us-east-1',runnerCount:1,weight:3},{kind:'managed',cloudProvider:'aws',region:'eu-west-1',runnerCount:1,weight:1}]);
  const yaml=f.uploads.get('miniperf-cloud.yml'),document=parse(yaml);
  assert.equal(document.execution[0].concurrency,10);
  assert.equal(document.execution[0].locations,undefined);
  assert.equal(document.provisioning,undefined);
  assert.equal(document.reporting.some(x=>x.module==='older-uploader'),false);
  assert.doesNotMatch(yaml,/bzm|older-uploader|mpak/);
  assert.equal(f.uploads.get('load.js'),script);
  assert.match(output,/runs\/run-0000000001/);
  assert.match(output,/share\/run\/abc/);
  assert.match(output,/Samples count: 4, 0\.00% failures/);
  assert.match(output,/Percentile 50%: 0\.100s/);
  assert.match(output,/not a MaxoPerf API key and is ignored/);
  assert.doesNotMatch(output,/bzmsecret|secretvalue/);
  assert.equal(f.calls.some(c=>c.key.endsWith('/cancel')),false);
});
test('credential-like settings.env entries never travel with a cloud upload',async t=>{
  const secrets=['ACME_API_KEY','VENDOR_API_ID','vendorApiSecret','SERVICE_TOKEN','DB_PASSWORD','DB_PASS','MYSQL_PWD','GITHUB_PAT',
    'PRIVATE_KEY','accessKeyId','AWS_CREDENTIALS','BASIC_AUTH','SESSION_COOKIE','MAXOPERF_PRIVATE_SETTING','UNREMARKABLE'];
  const kept={TARGET_ORIGIN:'http://shop.example',KEYSPACE:'orders',AUTHOR:'qa',PATH_PREFIX:'/v1',COMPAT:'on'};
  const entries={...Object.fromEntries(secrets.map(name=>[name,'withheld-value-'+name])),UNREMARKABLE:token,...kept};
  const f=await platform(t),dir=await project(t,{'test.yml':workload+'settings:\n  env: '+JSON.stringify(entries)+'\n','load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  const yaml=f.uploads.get('miniperf-cloud.yml');
  const {OBJC_DISABLE_INITIALIZE_FORK_SAFETY:bundled,...uploaded}=parse(yaml).settings.env;
  assert.deepEqual(uploaded,kept);
  assert.doesNotMatch(yaml,/withheld-value|mpak/);
  const notice=output.split('\n').find(line=>line.includes('are not uploaded:'));
  for(const name of secrets) assert.ok(notice.includes(name),name);
  assert.doesNotMatch(output,/withheld-value|secretvalue/);
});
test('a failed cloud verdict sets the CI exit code',async t=>{
  const f=await platform(t,{status:'failed',verdict:'failed'}),dir=await project(t,{'test.yml':workload,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,3,output);
});
test('a finished cloud run reads its report again after a passing fault, not after a refusal',async t=>{
  for(const [fault,expected,reads] of [[503,0,3],[403,1,1]]) {
    const f=await platform(t,{reportFaults:fault}),dir=await project(t,{'test.yml':workload,'load.js':script});
    const {code,output}=await miniperf(dir,['test.yml','-cloud','-o','modules.cloud.check-interval=10ms'],env(f));
    assert.equal(code,expected,output);
    assert.equal(f.calls.filter(c=>c.key.endsWith('/executive-summary')).length,reads);
    assert.equal(f.calls.some(c=>c.key.endsWith('/cancel')),false);
  }
});
test('an expired key is refused before anything is written and is never printed',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':workload,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],{...env(f),MAXOPERF_API_KEY:'mpak_expired_value'});
  assert.equal(code,1,output);
  assert.match(output,/\(401\).*Check the API key/);
  assert.doesNotMatch(output,/expired_value|run-0000000001/);
  assert.deepEqual(f.calls.filter(c=>!c.key.startsWith('GET ')),[]);
});
test('a key that expires during a cloud run says the run was not stopped and where to cancel it',async t=>{
  const f=await platform(t,{status:'running',expireAfterLaunch:true}),dir=await project(t,{'test.yml':workload,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud','-o','modules.cloud.check-interval=10ms'],env(f));
  assert.equal(code,1,output);
  assert.match(output,/run-0000000001 was not cancelled and may still be running.*cancel it at \S+\/runs\/run-0000000001/i);
  assert.match(output,/\(401\)/);
  assert.doesNotMatch(output,/secretvalue/);
});
test('unmappable settings and anonymous cloud use fail before any traffic or write',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':workload,'load.js':script});
  for(const [override,message] of [
    ['modules.cloud.dedicated-ips=true',/dedicated-ips.*not supported/i],
    ['modules.cloud.send-report-email=true',/send-report-email.*not supported/i],
    // Engine-metric upload settings have no MaxoPerf counterpart.
    ['modules.cloud.happysocks-address=http://127.0.0.1:1',/happysocks-address.*not supported/i],
    ['modules.cloud.send-monitoring=true',/send-monitoring.*not supported/i],
    ['modules.cloud.send-concurrency-metric=true',/send-concurrency-metric.*not supported/i],
    ['modules.cloud.surprise=1',/surprise.*not supported/i],
    ['modules.cloud.test-id=7',/test ID/i],
    ['execution.0.locations={"mars-1":1}',/mars-1.*us-east-1/s],
  ]) {
    const {code,output}=await miniperf(dir,['test.yml','-cloud','-o',override],env(f));
    assert.equal(code,1,output);
    assert.match(output,message);
  }
  const anonymous=await miniperf(dir,['test.yml','-cloud'],{MAXOPERF_API_URL:f.origin});
  assert.equal(anonymous.code,1);
  assert.match(anonymous.output,/MAXOPERF_API_KEY/);
  assert.equal(f.calls.some(c=>/^(POST|PATCH|PUT|DELETE) /.test(c.key)),false);
});
test('a cloud workload that selects any plugin contribution is rejected before a write',async t=>{
  const f=await platform(t),dir=await project(t,{'load.js':script});
  const plugin=join(dir,'node_modules','fix-plugin');
  await mkdir(plugin,{recursive:true});
  await writeFile(join(plugin,'package.json'),JSON.stringify({name:'fix-plugin',version:'1.0.0',type:'module',exports:'./index.js'}));
  await writeFile(join(plugin,'index.js'),`
const create=()=>({onSample(){},check:()=>true});
export default {manifest:{id:'fix',sdkVersion:'0.1.x',packageVersion:'1.0.0',configSchema:{type:'object'},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
  contributions:{services:{svc:{create}},reporters:{out:{}},listeners:{tap:{create}},aggregators:{sum:{create}},monitorSources:{src:{create:()=>async()=>[]}}}};`);
  const variants={
    reporting:{reporting:['fix:out']},
    service:{services:[{module:'fix:svc'}]},
    listener:{settings:{'sample-listeners':['tap']},modules:{tap:{class:'fix:tap'}}},
    aggregator:{settings:{aggregator:'fix:sum'}},
    monitor:{services:[{module:'monitoring','fix:src':[{label:'a',metric:'b'}]}]},
    binding:{provisioning:'maxoperf',reporting:['fix:out']},
  };
  for(const [name,extra] of Object.entries(variants)) {
    await writeFile(join(dir,name+'.yml'),JSON.stringify({
      execution:[{executor:'k6',concurrency:1,'hold-for':'1s',scenario:{script:'load.js'}}],
      ...extra,settings:{plugins:['fix-plugin'],...extra.settings},
      modules:{cloud:{test:'Checkout',project:'Shop','check-interval':'1ms'},...extra.modules}}));
    const {code,output}=await miniperf(dir,[name+'.yml',...(name==='binding'?[]:['-cloud']),...(name==='monitor'?['--allow-monitor','fix:src']:[])],{...env(f),MINIPERF_ALLOW_UNSIGNED_PLUGINS:'1'});
    assert.equal(code,1,name+': '+output);
    assert.match(output,/Plugin contributions cannot run in MaxoPerf cloud: fix:/,name+': '+output);
  }
  assert.equal(f.calls.some(c=>/^(POST|PATCH|PUT|DELETE) /.test(c.key)),false);
});
test('location listing and a saved test run need no local workload',async t=>{
  const f=await platform(t),dir=await project(t,{'empty.yml':'modules: {}\n','saved.yml':`
modules:
  cloud: {test-id: tst-0000000001, project: Shop, check-interval: 1ms, detach: true}
provisioning: cloud
`});
  const listed=await miniperf(dir,['empty.yml','-locations'],env(f));
  assert.equal(listed.code,0,listed.output);
  assert.match(listed.output,/us-east-1[\s\S]*pdc-0000000001\s+Lab/);
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  const run=await miniperf(dir,['saved.yml'],env(f));
  assert.equal(run.code,0,run.output);
  assert.match(run.output,/run-0000000001/);
  assert.equal(f.calls.filter(c=>c.key==='POST /v1/runs').length,1);
  assert.equal(f.calls.some(c=>c.key.endsWith('/cancel')),false);
});
test('-report uploads the local time series to MaxoPerf',async t=>{
  const f=await platform(t);
  const jtl='timeStamp,elapsed,label,responseCode,responseMessage,success,bytes,Latency,Connect,allThreads,grpThreads\n'+
    '1700000000000,100,checkout,200,OK,true,10,50,5,1,1\n1700000001000,120,checkout,200,OK,true,10,50,5,1,1\n';
  const dir=await project(t,{'replay.jtl':jtl,'test.yml':`
execution:
- executor: external-results-loader
  data-file: replay.jtl
modules:
  older-uploader:
    test: Checkout replay
    token: ${token}
`});
  const {code,output}=await miniperf(dir,['test.yml','-report'],{MAXOPERF_API_URL:f.origin});
  assert.equal(code,0,output);
  assert.equal(f.report.payload.provenance,'external');
  assert.equal(f.report.payload.buckets.length>0,true);
  assert.equal(f.report.revision,undefined);
  assert.equal(f.source,undefined);
  assert.match(output,/miniperf\/checkout-replay-results\/reports\/[a-f0-9]{64}/);
  assert.doesNotMatch(output,/secretvalue/);
  const off=await miniperf(dir,['test.yml','-report','-o','modules.older-uploader.send-data=false'],{MAXOPERF_API_URL:f.origin});
  assert.equal(off.code,0,off.output);
  assert.match(off.output,/send-data.*false/i);
});
const replayFiles={'replay.jtl':'timeStamp,elapsed,label,responseCode,responseMessage,success,bytes,Latency,Connect,allThreads,grpThreads\n'+
  '1700000000000,100,checkout,200,OK,true,10,50,5,1,1\n'};
const replayExecution=`
execution:
- executor: external-results-loader
  data-file: replay.jtl
`;
test('an unknown reporter in an existing file uploads once with a key and fails without one',async t=>{
  const f=await platform(t),dir=await project(t,{...replayFiles,'test.yml':replayExecution+`
reporting:
- module: older-uploader
  report-name: kept
modules:
  older-uploader: {project: Shop}
`});
  const anonymous=await miniperf(dir,['test.yml'],{MAXOPERF_API_URL:f.origin});
  assert.equal(anonymous.code,1,anonymous.output);
  assert.match(anonymous.output,/No reporter registered for "older-uploader".*"maxoperf"/);
  assert.equal(f.calls.length,0);
  const {code,output}=await miniperf(dir,['test.yml','-report','-public'],env(f));
  assert.equal(f.calls.filter(c=>c.key.startsWith('PUT ')&&c.key.endsWith('-results/reports')).length,1,output);
  assert.match(output,/not built in; uploading results/);
  assert.match(output,/miniperf\/kept-results\/reports/);
  assert.ok(f.calls.some(c=>c.key.endsWith('/share')),output+code);
});
// feature: modules/maxoperf
test('a class naming an uploader selects the upload under any package prefix',async t=>{
  const f=await platform(t),dir=await project(t,{...replayFiles,'test.yml':replayExecution+`
reporting: [older]
modules:
  older: {class: vendor.modules.hosted.OlderUploader, project: Shop}
`});
  const {code,output}=await miniperf(dir,['test.yml'],env(f));
  assert.equal(code,0,output);
  assert.equal(f.calls.filter(c=>c.key.endsWith('-results/reports')).length,1);
});
test('an address for another service is never contacted and never uploads anonymously',async t=>{
  const f=await platform(t);let hits=0;
  const other=createServer((req,res)=>{hits++;res.end('{}');});
  await new Promise(done=>other.listen(0,'127.0.0.1',done));
  t.after(()=>new Promise(done=>{other.closeAllConnections();other.close(done);}));
  const dir=await project(t,{...replayFiles,'test.yml':replayExecution+`
reporting: [maxoperf]
modules:
  maxoperf: {project: Shop, address: 'http://127.0.0.1:${other.address().port}'}
`});
  const anonymous=await miniperf(dir,['test.yml'],{MAXOPERF_API_URL:f.origin});
  assert.equal(anonymous.code,1,anonymous.output);
  assert.match(anonymous.output,/points to another service/);
  const keyed=await miniperf(dir,['test.yml'],env(f));
  assert.equal(keyed.code,0,keyed.output);
  assert.match(keyed.output,/address is ignored/);
  assert.equal(hits,0);
});
test('a 408 status poll counts as a transient miss and never cancels a healthy run',async t=>{
  const {createMaxoPerfCloudProvisioner}=await import('../dist/services/maxoperf-provider.js');
  const f=await platform(t,{status:'running',pollStatus:408});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const context={signal:new AbortController().signal};
  const cloud=createMaxoPerfCloudProvisioner({token,'test-id':'tst-0000000001',project:'Shop','check-interval':'1ms'},
    {workload:{plan:{executions:[]},config:{},projectDir:'.'},source:'cloud',hasLocalExecutions:false,onRemoteResults:()=>{}});
  await cloud.prepare(context);await cloud.startup(context);
  for(let n=0;n<4;n++){await new Promise(r=>setTimeout(r,5));assert.equal(await cloud.check(context),false);}
  assert.equal(f.calls.some(c=>c.key.endsWith('/cancel')),false);
});
// integration feature: modules/cloud
test('interrupting a cloud run stops it on MaxoPerf',async t=>{
  const {createMaxoPerfCloudProvisioner}=await import('../dist/services/maxoperf-provider.js');
  const f=await platform(t,{status:'running'});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const controller=new AbortController(),context={signal:controller.signal};
  const cloud=createMaxoPerfCloudProvisioner({token,'test-id':'tst-0000000001',project:'Shop','check-interval':'1ms'},
    {workload:{plan:{executions:[]},config:{},projectDir:'.'},source:'cloud',hasLocalExecutions:false,onRemoteResults:()=>{}});
  await cloud.prepare(context);await cloud.startup(context);
  assert.equal(await cloud.check(context),false);
  controller.abort();await cloud.shutdown(context);
  assert.equal(f.calls.filter(c=>c.key==='POST /v1/runs/run-0000000001/cancel').length,1);
});

const apmYaml=extra=>workload.replace('reporting:\n- module: older-uploader\n',`services:
- module: monitoring
  workspace:
  - {label: api, metric: p95, integration: wapm-0123456789, query: {key: latency, preset: latency_p95, service: checkout}}
${extra}
`);
const rule='  criteria:\n  - {source: api, metric: p95, above: 800, when: end}';

test('a workspace APM reference attaches the connection, writes an end-of-run criterion and never uploads it',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  assert.deepEqual(f.attachments,[{integrationId:'wapm-0123456789',queries:[{key:'latency',preset:'latency_p95',service:'checkout'}]}]);
  const [row]=f.tests[0].failureCriteria;
  assert.deepEqual([row.signalKind,row.subject,row.evaluator,row.endOnly,row.apmIntegrationId,row.apmSignalId,row.condition,row.threshold],
    ['apm','apm-metric','global-backend',true,'wapm-0123456789','latency','>',800]);
  assert.doesNotMatch(f.uploads.get('miniperf-cloud.yml'),/workspace|wapm|latency_p95|above/);
});

test('a second upload keeps the user\'s own criteria and the ids of MiniPerf-owned ones',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  const owned=f.tests[0].failureCriteria[0];
  const own={id:'crit-user',enabled:true,subject:'p95',label:'ANY',condition:'>',threshold:5,message:'mine'};
  f.tests[0].failureCriteria=[own,{...owned,id:'crit-kept'}];
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  assert.deepEqual(f.tests[0].failureCriteria.map(r=>r.id),['crit-user','crit-kept']);
});

test('an upload that would drop other APM attachments refuses before changing anything',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  f.attachments=[{integrationId:'wapm-aaaaaaaaaa',queries:[{key:'x'}]}];
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.notEqual(code,0);
  assert.match(output,/already has MaxoPerf APM attachments/);
  assert.equal(f.calls.some(c=>c.key==='PUT /v1/tests/tst-0000000001/apm'),false);
});

test('a console-only attachment without queries also stops an upload that would replace the list',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  f.attachments=[{integrationId:'wapm-aaaaaaaaaa',sendMetrics:true,queries:[]}];
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.notEqual(code,0);
  assert.match(output,/already has MaxoPerf APM attachments/);
  assert.equal(f.calls.some(c=>c.key==='PUT /v1/tests/tst-0000000001/apm'),false);
});

test('detaching MiniPerf queries keeps a console-only attachment without queries',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  const bare={integrationId:'wapm-bbbbbbbbbb',sendMetrics:true,queries:[]};
  f.attachments=[...f.attachments,bare];
  await writeFile(join(dir,'test.yml'),workload);
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  assert.deepEqual(f.attachments,[bare]);
});

test('launch-existing-test refuses workspace APM references it would never write',async t=>{
  const {createMaxoPerfCloudProvisioner}=await import('../dist/services/maxoperf-provider.js');
  const f=await platform(t,{status:'running'});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const services=[{module:'monitoring',workspace:[{label:'api',metric:'p95',integration:'wapm-0123456789',query:{key:'latency'}}],criteria:[{source:'api',metric:'p95',above:800,when:'end'}]}];
  const cloud=createMaxoPerfCloudProvisioner({token,'launch-existing-test':true,'test-id':'tst-0000000001',project:'Shop','check-interval':'1ms'},
    {workload:{plan:{executions:[]},config:{services},projectDir:'.'},source:'cloud',hasLocalExecutions:true,onRemoteResults:()=>{}});
  await assert.rejects(cloud.prepare({signal:new AbortController().signal}),/launch-existing-test cannot apply workspace APM/);
});

const attached={integrationId:'wapm-0123456789',sendMetrics:false,sendMarkers:true,tagRequests:false,traceSamplePercent:10};
test('an existing attachment keeps the settings set in the console',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  f.attachments=[{...attached,queries:[{key:'latency'}]}];
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  const [a]=f.attachments;
  assert.deepEqual([a.sendMetrics,a.sendMarkers,a.tagRequests,a.traceSamplePercent],[false,true,false,10]);
  assert.equal(a.queries[0].preset,'latency_p95');
});

const savedQuery={key:'latency',label:'Latency p95',unit:'ms',preset:'latency_p95',service:'checkout',query:'p95:trace{service:checkout}'};
const referenceYaml=apmYaml(rule).replace('query: {key: latency, preset: latency_p95, service: checkout}','query: {key: latency}');
const {query:expanded,...savedInput}=savedQuery;

test('a saved query is selected by its key and stays after the reference is removed',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':referenceYaml,'load.js':script});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  f.attachments=[{...attached,queries:[savedQuery]}];
  const first=await miniperf(dir,['test.yml','-cloud','-o','modules.cloud.test-id=tst-0000000001'],env(f));
  assert.equal(first.code,0,first.output);
  assert.deepEqual(f.attachments[0].queries,[savedInput]);
  await writeFile(join(dir,'test.yml'),workload);
  f.attachments=[{...attached,queries:[savedQuery]}];
  const second=await miniperf(dir,['test.yml','-cloud','-o','modules.cloud.test-id=tst-0000000001'],env(f));
  assert.equal(second.code,0,second.output);
  assert.deepEqual(f.attachments[0].queries,[savedQuery]);
  assert.deepEqual(f.tests[0].failureCriteria,[]);
});

test('a reference to a query that is not saved on the test stops the upload',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':referenceYaml,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.notEqual(code,0);
  assert.match(output,/no saved APM query latency/);
  assert.equal(f.calls.some(c=>c.key.startsWith('PUT /v1/tests/')&&c.key.endsWith('/apm')),false);
});

test('a preset query that stays on a connection is sent back without its expanded text',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  f.attachments=[{...attached,queries:[{key:'latency'},{...savedQuery,key:'console'}]}];
  await writeFile(join(dir,'test.yml'),workload);
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  assert.deepEqual(f.attachments[0].queries,[{...savedInput,key:'console'}]);
});

test('a query MiniPerf attached earlier can be removed from the workload',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  f.attachments=[{...attached,queries:[{key:'latency'},{key:'old'}]}];
  f.tests[0].failureCriteria.push({...f.tests[0].failureCriteria[0],id:'crit-old',apmSignalId:'old',message:'miniperf:api.old'});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  assert.deepEqual(f.attachments[0].queries.map(q=>q.key),['latency']);
  assert.equal(f.attachments[0].traceSamplePercent,10);
});

test('removing the workspace section detaches only what MiniPerf attached',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':apmYaml(rule),'load.js':script});
  assert.equal((await miniperf(dir,['test.yml','-cloud'],env(f))).code,0);
  const mine=f.attachments[0];
  f.attachments=[{...mine,queries:[...mine.queries,{key:'console'}]},{integrationId:'wapm-mine000000',queries:[{key:'z'}]}];
  await writeFile(join(dir,'test.yml'),workload);
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  assert.deepEqual(f.attachments.map(a=>[a.integrationId,a.queries.map(q=>q.key)]),[['wapm-0123456789',['console']],['wapm-mine000000',['z']]]);
  assert.deepEqual(f.tests[0].failureCriteria,[]);
});

for(const [name,yaml,pattern] of [
  ['a reference without an end criterion',apmYaml(''),/needs an end-of-run criterion/],
  ['a criterion that is not end-only',apmYaml(rule.replace('when: end','when: always')),/when: end/],
  ['a criterion with a window',apmYaml(rule.replace('when: end','when: end, window: 5m')),/one numeric threshold/],
  ['a malformed integration id',apmYaml(rule).replace('wapm-0123456789','abc'),/wapm-/],
  ['an unknown field',apmYaml(rule).replace('integration:','extra: x, integration:'),/unexpected fields/],
]) test('workspace APM reference with '+name+' fails before any write',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':yaml,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.notEqual(code,0);
  assert.match(output,pattern);
  assert.equal(f.calls.some(c=>c.key==='POST /v1/tests'),false);
});

test('a launch interrupted before its reply is replayed with the same key and the run is cancelled',async t=>{
  const {createMaxoPerfCloudProvisioner}=await import('../dist/services/maxoperf-provider.js');
  const f=await platform(t,{status:'running',dropRunReply:true});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const context={signal:new AbortController().signal};
  const cloud=createMaxoPerfCloudProvisioner({token,'test-id':'tst-0000000001',project:'Shop','check-interval':'1ms'},
    {workload:{plan:{executions:[]},config:{},projectDir:'.'},source:'cloud',hasLocalExecutions:false,onRemoteResults:()=>{}});
  await cloud.prepare(context);
  await assert.rejects(cloud.startup(context));
  await cloud.shutdown(context);
  assert.equal(f.runKeys.length,2);
  assert.equal(f.runKeys[0],f.runKeys[1]);
  assert.equal(f.calls.filter(c=>c.key==='POST /v1/runs/run-0000000001/cancel').length,1);
});

test('a lost launch reply followed by a refused key still says a run may be running',async t=>{
  const f=await platform(t,{status:'running',dropRunReply:true,expireAfterLaunch:true}),dir=await project(t,{'test.yml':workload,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,1,output);
  assert.match(output,/interrupted launch could not be resolved; check the MaxoPerf console for a run of test tst-0000000001/);
  assert.equal(f.runKeys.length,1);
  assert.equal(f.calls.filter(c=>c.key==='POST /v1/runs').length,2);
});

for(const status of [422,403]) test('a launch the platform refused ('+status+') is not replayed and keeps its own error',async t=>{
  const {createMaxoPerfCloudProvisioner}=await import('../dist/services/maxoperf-provider.js');
  const f=await platform(t,{status:'running',rejectRun:status});
  f.tests.push({testId:'tst-0000000001',name:'Saved',projectId:'prj-0000000001'});
  process.env.MAXOPERF_API_URL=f.origin;t.after(()=>delete process.env.MAXOPERF_API_URL);
  const context={signal:new AbortController().signal};
  const cloud=createMaxoPerfCloudProvisioner({token,'test-id':'tst-0000000001',project:'Shop','check-interval':'1ms'},
    {workload:{plan:{executions:[]},config:{},projectDir:'.'},source:'cloud',hasLocalExecutions:false,onRemoteResults:()=>{}});
  await cloud.prepare(context);
  await assert.rejects(cloud.startup(context),e=>e.status===status);
  await cloud.shutdown(context);
  assert.equal(f.runKeys.length,1);
  assert.equal(f.calls.some(c=>c.key==='POST /v1/runs/run-0000000001/cancel'),false);
});

test('a named workspace and project that do not exist yet are created',async t=>{
  const f=await platform(t),dir=await project(t,{'test.yml':workload.replace('project: Shop','project: Fresh\n    workspace: Staging'),'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,0,output);
  assert.deepEqual(f.workspaces,['Staging']);
  assert.deepEqual(f.calls.find(c=>c.key==='POST /v1/projects').body,{workspaceId:'ws-0000000002',name:'Fresh'});
});

test('executions with different load shapes run as members of one Vario test',async t=>{
  const f=await platform(t);
  const two=workload.replace('modules:',`- executor: k6
  concurrency: 5
  hold-for: 10m
  locations: {eu-west-1: 1}
  scenario: {script: load.js}
modules:`);
  const dir=await project(t,{'test.yml':two,'load.js':script});
  const first=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(first.code,0,first.output);
  assert.match(first.output,/members of the Vario test "Checkout"/);
  const [one,other,master]=f.tests;
  assert.deepEqual([one.name,other.name,master.name],['Checkout [execution 1]','Checkout [execution 2]','Checkout']);
  assert.deepEqual([one.type,other.type,master.type,master.varioIntent],['single','single','vario','generic']);
  assert.deepEqual([one.loadProfile.virtualUsers,one.loadProfile.durationSeconds,one.loadProfile.rampUpSeconds],[10,120,30]);
  assert.deepEqual([other.loadProfile.virtualUsers,other.loadProfile.durationSeconds,other.loadProfile.rampUpSeconds],[5,600,0]);
  assert.deepEqual(other.locationPlan.rows.map(row=>row.region),['eu-west-1']);
  assert.deepEqual(master.members.map(row=>[row.sourceTestId,row.position]),[[one.testId,1],[other.testId,2]]);
  // Each member carries only its own execution.
  for(const [row,users] of [[one,10],[other,5]]) {
    const uploaded=parse(f.uploads.get(row.testId+'/miniperf-cloud.yml'));
    assert.deepEqual(uploaded.execution.map(x=>x.concurrency),[users]);
  }
  assert.equal(f.calls.find(c=>c.key==='POST /v1/runs').body.testId,master.testId);
  // A second upload updates the same three tests.
  const again=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(again.code,0,again.output);
  assert.equal(f.tests.length,3);
  assert.deepEqual(f.calls.filter(c=>c.key==='PATCH /v1/tests/'+master.testId).at(-1).body.vario.members.map(row=>row.sourceTestId),[one.testId,other.testId]);
  // One shared shape cannot silently overwrite the Vario test.
  const same=await project(t,{'test.yml':workload,'load.js':script}),before=f.calls.length;
  const refused=await miniperf(same,['test.yml','-cloud'],env(f));
  assert.equal(refused.code,1,refused.output);
  assert.match(refused.output,/is a Vario test/);
  assert.equal(f.calls.slice(before).some(c=>/^(POST|PATCH|PUT|DELETE) /.test(c.key)),false);
});

test('a Vario mapping is refused before any write when a single test holds the name or APM is referenced',async t=>{
  const f=await platform(t);
  const two=workload.replace('modules:',`- executor: k6
  concurrency: 5
  hold-for: 10m
  locations: {us-east-1: 3, eu-west-1: 1}
  scenario: {script: load.js}
modules:`);
  f.tests.push({testId:'tst-0000000001',name:'Checkout',type:'single'});
  const dir=await project(t,{'test.yml':two,'load.js':script});
  const {code,output}=await miniperf(dir,['test.yml','-cloud'],env(f));
  assert.equal(code,1,output);
  assert.match(output,/is a single test/);
  assert.equal(f.calls.some(c=>/^(POST|PATCH|PUT|DELETE) /.test(c.key)),false);
});

test('settings of either spelling give the same result and an unknown key is refused',async()=>{
  const {hostedSettings}=await import('../dist/services/maxoperf-provider.js');
  const kebab={'report-name':'n','generate-failed-transactions':true,'upload-evidence':true},camel={reportName:'n',generateFailedTransactions:true,uploadEvidence:true};
  assert.deepEqual(hostedSettings({maxoperf:camel},[]),hostedSettings({maxoperf:kebab},[]));
  assert.throws(()=>hostedSettings({maxoperf:{bogus:1}},[]),/Setting bogus is not supported with MaxoPerf\. Remove it to continue\./);
  // Provisioner keys and the keys that are dropped instead of refused still pass.
  const own={assets:[],'api-origin':'http://x','token':'t',class:'maxoperf','send-interval':1,'dedicated-ips':true};
  assert.deepEqual(hostedSettings({maxoperf:own},[]),{token:'t'});
});
