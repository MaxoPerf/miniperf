// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import {caseEvents,rowEvents,sampleOutcome} from '../dist/executors/functional/readers.js';
import {readMochaCases} from '../dist/executors/import-mocha.js';

const SECRET='s3cr3t-value';
async function withEnv(env,run){
  const saved={};
  for(const key of Object.keys(env)){saved[key]=process.env[key];if(env[key]===undefined)delete process.env[key];else process.env[key]=env[key];}
  try{return await run();}finally{for(const key of Object.keys(env)){if(saved[key]===undefined)delete process.env[key];else process.env[key]=saved[key];}}
}
const platform=run=>withEnv({MINIPERF_RESULT_PROFILE:'platform',MINIPERF_REDACT_ENV:undefined},run);
const off=run=>withEnv({MINIPERF_RESULT_PROFILE:undefined,MINIPERF_REDACT_ENV:undefined},run);
const id=executor=>({scenarioId:'s',executor});
const tx=(cases,executor)=>caseEvents(cases,id(executor)).find(event=>event.sampleKind==='transaction');
const base={timestampMs:1000,elapsedMs:5};

// feature: executors/junit
test('profile off keeps today\'s events for junit, testng, mocha and selenium cases',()=>off(()=>{
  const junit={...base,label:'com.acme.LoginTest::logsIn',status:'failed',failureKind:'assertion',message:'expected 3',stacktrace:'AssertionError: expected 3 but was 4'};
  assert.deepEqual(caseEvents([junit],id('junit')),[
    {kind:'functional-case',timestamp:1000,timestampMs:1000,scenarioId:'s',executor:'junit',label:junit.label,status:'failed',elapsedMs:5,message:'expected 3',stacktrace:junit.stacktrace},
    {kind:'observation',timestamp:1000,timestampMs:1000,scenarioId:'s',executor:'junit',label:junit.label,sampleKind:'transaction',
      error:{code:'',message:'expected 3'},outcome:'failed_assertion',elapsedMs:5},
  ]);
  const mocha={...base,label:'Math adds two',caseName:'adds two',status:'broken',failureKind:'unknown',message:'boom'};
  assert.deepEqual(tx([mocha],'mocha'),{kind:'replay-unclassified',timestamp:1000,timestampMs:1000,scenarioId:'s',executor:'mocha',label:'Math adds two',
    sampleKind:'transaction',error:{code:'',message:'boom'},outcome:'unclassified',failureObserved:true,elapsedMs:5});
  const testng={...base,label:'a.B::c',status:'unknown'};
  assert.deepEqual(tx([testng],'testng'),{kind:'replay-unclassified',timestamp:1000,timestampMs:1000,scenarioId:'s',executor:'testng',label:'a.B::c',
    sampleKind:'transaction',outcome:'unclassified',elapsedMs:5});
  const selenium={...base,label:'Open',status:'failed',failureKind:'assertion',message:'AssertionError: title was X'};
  assert.deepEqual(tx([selenium],'selenium').error,{code:'',message:'AssertionError: title was X'});
}));

// feature: executors/junit
test('profile on plain labels, outcomes and errors per executor',()=>platform(()=>{
  const failed=(label,extra={})=>({...base,label,status:'failed',...extra});
  const junit=tx([failed('com.acme.LoginTest::logsIn',{failureKind:'assertion',stacktrace:'AssertionError: expected 3 but was 4\n at x'})],'junit');
  assert.equal(junit.label,'logsIn');assert.equal(junit.outcome,'failed_assertion');
  assert.deepEqual(junit.error,{code:'',message:'AssertionError: expected 3 but was 4\n at x'});
  assert.equal(tx([failed('a::b',{failureKind:'assertion',stacktrace:'x'.repeat(5000)})],'junit').error.message.length,4096);
  const testng=tx([failed('com.acme.T::checks',{failureKind:'assertion',stacktrace:'java.lang.AssertionError: boom\n at y'})],'testng');
  assert.equal(testng.label,'checks');assert.equal(testng.outcome,'failed_error_code');
  assert.deepEqual(testng.error,{code:'400',message:'AssertionError: boom'});
  for(const executor of ['pytest','robot']){
    const row=tx([failed('tests/a.py::test_x',{failureKind:'unknown',message:'bad'})],executor);
    assert.equal(row.label,'test_x');assert.equal(row.outcome,'failed_error_code');assert.deepEqual(row.error,{code:'400',message:'bad'});
  }
  assert.deepEqual(tx([failed('tests/a.py::test_x',{failureKind:'unknown'})],'pytest').error,{code:'400',message:'unknown error'});
  const mocha=tx([failed('Math adds two',{caseName:'adds two',failureKind:'unknown',message:'no'})],'mocha');
  assert.equal(mocha.label,'adds two');assert.equal(mocha.outcome,'failed_error_code');assert.deepEqual(mocha.error,{code:'400',message:'no'});
  const pw=tx([failed('spec',{failureKind:'unknown',message:'timeout'})],'playwright');
  assert.equal(pw.label,'spec');assert.deepEqual(pw.error,{code:'500',message:'timeout'});assert.equal(pw.outcome,'failed_error_code');
  assert.equal(tx([failed('spec',{failureKind:'unknown',responseCode:'404'})],'playwright').error.code,'404');
  assert.equal(tx([failed('spec',{failureKind:'unknown',responseCode:'200'})],'playwright').error.code,'500');
  // A failed expect is an assertion, with or without an error status of the page.
  for(const responseCode of [undefined,'200','404'])
    assert.equal(tx([failed('spec',{failureKind:'assertion',responseCode,message:'expect(received).toBe(expected)'})],'playwright').outcome,'failed_assertion');
  const selenium=tx([failed('Open',{failureKind:'assertion',message:'AssertionError: title was X'})],'selenium');
  assert.equal(selenium.label,'Open');assert.equal(selenium.outcome,'failed_assertion');assert.deepEqual(selenium.error,{code:'',message:'AssertionError: title was X'});
  const coded=tx([failed('x::y',{failureKind:'error-code',responseCode:'503',message:'down'})],'pytest');
  assert.equal(coded.outcome,'failed_error_code');assert.deepEqual(coded.error,{code:'503',message:'down'});
  const unknown=tx([{...base,label:'a::b',status:'unknown'}],'pytest');
  assert.equal(unknown.kind,'replay-unclassified');assert.equal(unknown.outcome,'unclassified');assert.equal(unknown.error,undefined);
  const broken=tx([{...base,label:'a::b',status:'broken',failureKind:'unknown',message:'m'}],'pytest');
  assert.equal(broken.kind,'observation');assert.equal(broken.failureObserved,undefined);
  // the case event keeps the original label and steps use the plain one
  const events=caseEvents([{...base,label:'a.B::c',status:'passed',steps:[{label:'s',elapsedMs:1,failed:false}]}],id('junit'));
  assert.equal(events[0].label,'a.B::c');assert.equal(events.at(-1).label,'c');
}));

// feature: executors/junit
test('an error-code case without a response code still throws',()=>platform(()=>{
  assert.throws(()=>caseEvents([{...base,label:'x',status:'failed',failureKind:'error-code'}],id('pytest')),/code/i);
}));

// feature: executors/selenium
test('sampleOutcome and rowEvents',()=>{
  assert.equal(sampleOutcome(true,'500','x'),'passed');
  assert.equal(sampleOutcome(false,'404','x'),'failed_error_code');
  assert.equal(sampleOutcome(false,'200','x'),'failed_assertion');
  assert.equal(sampleOutcome(false,'','x'),'failed_assertion');
  assert.equal(sampleOutcome(false,undefined,'x'),'failed_assertion');
  assert.equal(sampleOutcome(false,'200','Non HTTP response message: boom'),'failed_error_code');
  assert.equal(sampleOutcome(false,'200','Embedded resource download error: a'),'failed_error_code');
  const row=(extra)=>({timeStamp:2000,elapsed:7,Latency:3,label:'GET /',bytes:10,responseCode:'200',responseMessage:'OK',allThreads:2,success:'true',...extra});
  const common={timestamp:1,timestampMs:1,scenarioId:'s',executor:'apiritif',label:'case'};
  const events=rowEvents({label:'case',status:'passed',timestampMs:1,elapsedMs:1,rows:[row(),row({success:'false',responseCode:'404',responseMessage:'Not Found'}),
    row({success:'false',responseMessage:'Non HTTP response message: x',responseCode:'500'}),row({success:'false',responseCode:'200',responseMessage:'',label:''})]},common);
  assert.equal(events.length,4);
  assert.deepEqual(events[0],{kind:'observation',...common,timestamp:2000,timestampMs:2000,label:'GET /',sampleKind:'transaction',outcome:'passed',
    elapsedMs:7,latencyMs:3,connectMs:0,bytes:10,concurrency:2,partitionId:'users',responseCode:'200'});
  assert.deepEqual([events[1].outcome,events[1].error],['failed_error_code',{code:'404',message:'Not Found'}]);
  assert.equal(events[2].outcome,'failed_error_code');
  assert.deepEqual([events[3].outcome,events[3].label,events[3].error],['failed_assertion','case',{code:'200',message:'unknown error'}]);
});

// feature: executors/junit
test('rows replace the single transaction event in caseEvents',()=>{
  const rows=[{timeStamp:5,elapsed:1,Latency:1,label:'r',bytes:1,responseCode:'200',responseMessage:'OK',allThreads:1,success:'true'}];
  const events=caseEvents([{label:'case',status:'passed',timestampMs:1,elapsedMs:1,rows}],id('apiritif'));
  assert.deepEqual(events.map(event=>event.kind+':'+(event.sampleKind??'')),['functional-case:','observation:transaction']);
  assert.equal(events[1].label,'r');
});

// feature: executors/junit
test('redact list values are masked in labels, messages and stack traces, including encoded forms',()=>withEnv({
  MINIPERF_RESULT_PROFILE:'platform',MINIPERF_REDACT_ENV:'API_TOKEN',API_TOKEN:SECRET+' a/b'},()=>{
  const forms=[SECRET+' a/b',encodeURIComponent(SECRET+' a/b')];
  const events=caseEvents(forms.map(form=>({...base,label:'t::name '+form,status:'failed',failureKind:'assertion',message:'m '+form,stacktrace:'AssertionError '+form})),id('junit'));
  assert.ok(events.length>0);
  assert.doesNotMatch(JSON.stringify(events),/s3cr3t-value/);
  assert.match(JSON.stringify(events),/\*{8}/);
  const rows=rowEvents({label:'c',status:'failed',timestampMs:1,elapsedMs:1,rows:[{timeStamp:1,elapsed:1,Latency:1,label:'L '+forms[1],bytes:0,responseCode:'200',responseMessage:'M '+forms[0],allThreads:1,success:'false'}]},{});
  assert.doesNotMatch(JSON.stringify(rows),/s3cr3t-value/);
}));

// feature: executors/mocha
test('mocha keeps the test title as the case name only on the profile',async()=>{
  const report={stats:{start:'2026-01-01T00:00:00.000Z',tests:1,passes:0,pending:0,failures:1},
    tests:[{title:'adds two',fullTitle:'Math adds two',duration:1,err:{message:'x'}}],failures:[{title:'adds two',fullTitle:'Math adds two',duration:1,err:{message:'x'}}]};
  assert.equal(await off(()=>readMochaCases(report)[0].caseName),undefined);
  assert.equal(await platform(()=>readMochaCases(report)[0].caseName),'adds two');
});

// feature: executors/robot
test('a secret is masked in case names and step names, with and without the profile, also where a trace is cut',()=>{
  for (const profile of [undefined,'platform']) withEnv({MINIPERF_RESULT_PROFILE:profile,MINIPERF_REDACT_ENV:'API_TOKEN',API_TOKEN:SECRET},()=>{
    const events=caseEvents([{...base,label:'t::login '+SECRET,caseName:'login '+SECRET,status:'failed',failureKind:'assertion',message:'no '+SECRET,
      stacktrace:'x'.repeat(16380)+SECRET,steps:[{label:'type '+SECRET,status:'failed',assertion:true,timestampMs:1,elapsedMs:1,message:'bad '+SECRET}]}],id('robot'));
    assert.ok(events.some(event=>event.stepLabel==='type ********'));
    assert.doesNotMatch(JSON.stringify(events),new RegExp(SECRET.slice(0,4)));
  });
});
