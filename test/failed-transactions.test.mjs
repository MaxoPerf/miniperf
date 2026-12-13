import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,mkdir,stat} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {ResultAggregator} from '../dist/results.js';
import {createExternalReporter} from '../dist/services/hosted.js';
import {compileConfig} from '../dist/config.js';

const cli=resolve('dist/cli.js');
const session={'session-id':3,'test-id':7,signature:'priv-signature','send-data':false};
const enabled={'generate-failed-transactions':true};
async function fixture(t){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-eft-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'failed_transactions.json');
  const results=new ResultAggregator();
  const warnings=[];
  const opts={explicitHosted:true,artifactsDir:dir,results,warning:text=>warnings.push(text),fetch:()=>assert.fail('unexpected request')};
  return {dir,path,results,warnings,opts,read:async()=>JSON.parse(await readFile(path,'utf8'))};
}

test('functional report preserves per-case timing and classifies only case-sensitive assertion markers',async t=>{
  const f=await fixture(t);
  const reporter=createExternalReporter(session,enabled,{...f.opts,functionalMode:true});
  const sample={kind:'functional-case',status:'failed',timestamp:1234000,timestampMs:1234000,elapsedMs:250,label:'cart',message:'priv-signature token=private'};
  for(const diff of [{status:'passed'},{status:'skipped'},{stacktrace:'raised AssertionError: hidden-trace'},
    {status:'broken',message:'assertionerror missing',elapsedMs:null},{label:'',scenarioRef:'suite',message:'AssertionError'}])
    await reporter.onSample({...sample,...diff});
  await Promise.all([reporter.flush(),reporter.flush()]);
  const {transactions,reportInfo}=await f.read();
  assert.equal(reportInfo.type,'FAILED_TRANSACTIONS');
  assert.equal(reportInfo.sessionId,3);
  assert.equal(reportInfo.testId,7);
  assert.ok(Math.abs(reportInfo.timestamp-Date.now()/1000)<10);
  assert.equal(transactions.length,3);
  const [assertion,broken,fallback]=transactions;
  assert.equal(assertion.timestamp,1234);
  assert.equal(assertion.duration,0.25);
  assert.equal(assertion.assertions[0].name,'assert::cart');
  assert.equal(broken.duration,null);
  assert.deepEqual(broken.errors,[{cnt:1,msg:'assertionerror missing',tag:null,rc:null,type:0,urls:{},responseBodies:[]}]);
  assert.equal(fallback.assertions[0].name,'assert::suite');
  assert.doesNotMatch(JSON.stringify(transactions),/hidden-trace|private|priv-signature/);
  if(process.platform!=='win32')assert.equal((await stat(f.path)).mode&0o777,0o600);
  assert.deepEqual(f.warnings,[]);
});

test('load reports group labels, partition assertions and keep embedded resources separate',async t=>{
  const f=await fixture(t);
  const reporter=createExternalReporter(session,enabled,f.opts);
  for(const [outcome,message] of [['failed_error_code','unavailable'],['failed_error_code','unavailable'],
    ['failed_assertion','expected'],['failed_error_code','AssertionError mismatch'],['passed','']]){
    const event={kind:'observation',scenarioId:'cart',timestamp:3000,timestampMs:3000,sampleKind:'transaction',executor:'jmeter',
      label:message?'checkout':'success',elapsedMs:25,outcome,...(message&&{error:{code:'503',message}})};
    f.results.add(event);
    await reporter.onSample(event);
  }
  await reporter.flush();
  const {transactions}=await f.read();
  assert.equal(transactions.length,1);
  const [row]=transactions;
  assert.equal(row.label,'checkout');
  assert.equal(row.duration,null);
  assert.equal(row.timestamp,null);
  assert.equal(row.errors.length,1);
  assert.equal(row.errors[0].cnt,2);
  assert.equal(row.errors[0].rc,'503');
  assert.deepEqual(row.assertions.map(a=>a.failureMessage).sort(),['AssertionError mismatch','expected']);
});

test('empty reports, invalid options and write failures preserve the session contract',async t=>{
  const f=await fixture(t);
  assert.throws(()=>createExternalReporter(session,{'generate-failed-transactions':'true'},f.opts),/boolean/i);
  assert.throws(()=>createExternalReporter({...session,signature:undefined},enabled,f.opts),/signature/i);
  await createExternalReporter(session,enabled,f.opts).flush();
  assert.deepEqual((await f.read()).transactions,[]);
  await rm(f.path);await mkdir(f.path);
  await createExternalReporter(session,enabled,f.opts).flush();
  assert.equal(f.warnings.length,1);
  assert.match(f.warnings[0],/failed_transactions.json/);
});

test('failed transaction settings accept either spelling without changing custom reporter options',async()=>{
  const read=(options,reporter)=>compileConfig(['load.yaml'],{readSource:async()=>({path:'load.yaml',content:JSON.stringify({
    modules:{blazemeter:options},reporting:[{module:'blazemeter',...reporter},{module:'custom',sessionId:'literal'}]})})});
  const camel=(await read({generateFailedTransactions:true},{sendData:false,sessionId:3,testId:7})).config;
  const legacy=(await read(enabled,{'send-data':false,'session-id':3,'test-id':7})).config;
  assert.deepEqual(camel,legacy);
  assert.equal(camel.reporting[1].sessionId,'literal');
  const {config}=await compileConfig(['load.yaml'],{readSource:async()=>({path:'load.yaml',content:JSON.stringify(legacy)}),
    overrides:['reporting.0.sessionId=9','reporting.1.sessionId=user','modules.blazemeter.generateFailedTransactions=false']});
  assert.equal(config.reporting[0]['session-id'],9);
  assert.equal(config.reporting[1].sessionId,'user');
  assert.equal(config.modules.blazemeter['generate-failed-transactions'],false);
  await assert.rejects(read({...enabled,generateFailedTransactions:true},{}),/generate-failed-transactions/);
  await assert.rejects(read(enabled,{sessionId:1,'session-id':1}),/session-id/);
});

async function run(t,config){
  const f=await fixture(t);
  const out=join(f.dir,'out');
  const input={modules:{blazemeter:{generateFailedTransactions:true},...config.modules},
    reporting:[{module:'blazemeter',sendData:false,sessionId:3,testId:7,signature:'priv-signature'}],
    execution:config.execution,settings:{artifactsDir:out,...config.settings}};
  await writeFile(join(f.dir,'run.json'),JSON.stringify(input));
  return {dir:f.dir,async check(){
    await promisify(execFile)(process.execPath,[cli,'-n','run.json'],{cwd:f.dir,env:{...process.env,HOME:f.dir},signal:t.signal,timeout:20000});
    const body=await readFile(join(out,'failed_transactions.json'),'utf8');
    assert.doesNotMatch(body,/priv-signature|private-marker/);
    return JSON.parse(body);
  }};
}

test('CLI reports browser-style JUnit failures from real pytest without a provider connection',
  {skip:!process.env.MINIPERF_TEST_PYTEST,timeout:30000},async t=>{
  const f=await run(t,{settings:{aggregator:'functional-consolidator'},modules:{pytest:{command:process.env.MINIPERF_TEST_PYTEST}},
    execution:[{executor:'pytest',scenario:{script:'test_checkout.py'}}]});
  await writeFile(join(f.dir,'test_checkout.py'),`import pytest
def test_pass(): pass
def test_failed(): raise AssertionError('token=private-marker')
@pytest.fixture
def unavailable(): raise RuntimeError("offline")
def test_broken(unavailable): pass
@pytest.mark.skip(reason="out")
def test_skip(): pass
`);
  const {transactions}=await f.check();
  assert.equal(transactions.length,2);
  assert.match(transactions.find(r=>r.assertions.length).assertions[0].name,/test_failed/);
  assert.equal(transactions.find(r=>r.errors.length).errors[0].rc,null);
});

test('CLI replay keeps a failed embedded request under the parent transaction without extra KPI samples',async t=>{
  const f=await run(t,{settings:{captureErrorBodies:false},execution:[{executor:'external-results-loader',scenario:{dataFile:'page.jtl'}}]});
  await writeFile(join(f.dir,'page.jtl'),`<testResults>
<httpSample t="12" ts="1700000000000" s="false" lb="checkout" rc="200" rm="missing resources">
  <httpSample t="3" ts="1700000000001" s="true" lb="ok" rc="200"/>
  <httpSample t="2" ts="1700000000002" s="false" lb="missing image" rc="404">
    <java.net.URL>https://store.example/img?token=private-marker</java.net.URL>
  </httpSample>
</httpSample>
</testResults>`);
  const {transactions}=await f.check();
  assert.equal(transactions.length,1);
  assert.equal(transactions[0].failedEmbeddedResources.length,1);
  const [resource]=transactions[0].failedEmbeddedResources;
  assert.equal(resource.statusCode,'404');
  assert.match(resource.url,/^https:\/\/store\.example\//);
  const kpis=(await readFile(join(f.dir,'out','maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
  assert.equal(kpis.filter(row=>row.label==='checkout'&&row.outcome==='all').reduce((n,r)=>n+r.count,0),1);
});

test('final upload writes only after a provider session exists and before submitting metrics',async t=>{
  for(const generate of [true,false]){
    const f=await fixture(t);
    const calls=[];
    f.results.add({timestampMs:1000,scenarioId:'cart',executor:'fixture',label:'checkout',sampleKind:'transaction',
      outcome:'passed',elapsedMs:100,bytes:12,latencyMs:90,concurrency:1,partitionId:'worker',responseCode:'200'});
    const reporter=createExternalReporter({}, {'generate-failed-transactions':generate},{...f.opts,fetch:async url=>{
      const path=new URL(url).pathname;
      calls.push(path);
      if(path==='/api/v4/sessions'){
        await assert.rejects(f.read(),{code:'ENOENT'});
        return Response.json({result:{session:{id:5,testId:9},master:{id:1},signature:'secret'}});
      }
      if(generate)assert.equal((await f.read()).reportInfo.sessionId,5);
      else await assert.rejects(f.read(),{code:'ENOENT'});
      return Response.json({response_code:200});
    }});
    await reporter.flush();
    assert.deepEqual(calls,['/api/v4/sessions','/submit.php','/api/v4/sessions/5/terminate-external']);
  }
});

test('the documented session example resolves the environment and retains only failed cases',
  {skip:!process.env.MINIPERF_TEST_PYTEST,timeout:30000},async t=>{
  const {dir}=await fixture(t);
  const docs=await readFile(resolve('docs/services.md'),'utf8');
  const yaml=docs.split('## Save failed transactions for a reporting session')[1].split('```yaml\n')[1].split('```')[0];
  await writeFile(join(dir,'load.yaml'),yaml);
  await mkdir(join(dir,'tests'));
  await writeFile(join(dir,'tests','test_page.py'),'def test_ok(): pass\ndef test_failure(): raise AssertionError("incorrect")\n');
  const env={...process.env,HOME:dir,BZA_SESSION_ID:'fixture-run',BZA_SESSION_TOKEN:'signature-private',
    PATH:join(process.env.MINIPERF_TEST_PYTEST,'..')+':'+process.env.PATH};
  await promisify(execFile)(process.execPath,[cli,'-n','load.yaml'],{cwd:dir,env,signal:t.signal,timeout:20000});
  const body=await readFile(join(dir,'out','failed_transactions.json'),'utf8');
  assert.doesNotMatch(body,/signature-private/);
  const report=JSON.parse(body);
  assert.equal(report.reportInfo.sessionId,'fixture-run');
  assert.equal(report.transactions.length,1);
  assert.match(report.transactions[0].assertions[0].name,/test_failure/);
});
