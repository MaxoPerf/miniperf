import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { readRobotCases } from '../dist/executors/functional/robot-results.js';
import { caseEvents } from '../dist/executors/functional/readers.js';

const exec = promisify(execFile);
const cli = resolve('dist/cli.js');
const identity = {scenarioId:'scenario-robot', scenarioRef:'keywords', executor:'robot'};

test('Robot keyword timing and exception provenance survive legacy XML without inferring durations or HTTP status', () => {
  const xml = `<robot><suite name="Parent"><suite name="Child"><test name="Case">
    <kw name="Missing time"><status status="PASS" starttime="20250102 03:04:05.001"/></kw>
    <kw name="Failed"><msg level="DEBUG">Traceback (most recent call last):&#10;AssertionError: other</msg>
      <status status="FAIL" starttime="20250102 03:04:06.010" endtime="20250102 03:04:06.010">other</status></kw>
    <kw name="Never"><status status="NOT RUN"/></kw>
    <status status="FAIL" starttime="20250102 03:04:05.001" endtime="20250102 03:04:06.010">other</status>
    </test></suite></suite></robot>`;
  const cases = readRobotCases(xml);
  assert.equal(cases[0].label,'Parent.Child::Case');
  assert.equal(cases[0].elapsedMs,1009);
  const events = caseEvents(cases,identity), steps=events.filter(event=>event.sampleKind==='step');
  assert.deepEqual(steps.map(step=>[step.stepLabel,step.elapsedMs,step.outcome]),[['Missing time',null,'passed'],['Failed',0,'unclassified']]);
  assert.equal(steps[1].failureObserved,true);
  assert.equal(steps[1].timestampMs,Date.parse('2025-01-02T03:04:06.010'));
  assert.ok(steps.every(step=>step.responseCode===undefined));
  assert.equal(events[0].steps[2].status,'not-run');
  assert.throws(()=>readRobotCases(xml.replace('20250102 03:04:05.001','invalid')),/timestamp/);
});

test('native Robot CLI keeps repeated and nested cases, keyword clocks, verdicts and scoped totals', {
  skip:!process.env.MINIPERF_TEST_ROBOT && 'Set MINIPERF_TEST_ROBOT to the native Robot executable',timeout:45000,
},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'robot-keywords-')), suite=join(dir,'suites'), artifacts=join(dir,'artifacts');
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(503,{'content-type':'text/plain'}).end('wire body only');});
  server.listen(0,'127.0.0.1'); await once(server,'listening');
  t.after(()=>new Promise(resolve=>{server.closeAllConnections();server.close(resolve);}));
  await mkdir(suite);
  await writeFile(join(suite,'Native.py'), `from urllib.request import urlopen
from urllib.error import HTTPError

def observe_status(url):
    try:
        return urlopen(url).status
    except HTTPError as error:
        return error.code
`);
  await writeFile(join(suite,'keywords.robot'), `*** Settings ***
Library    Native.py

*** Keywords ***
Repeat Pair
    Sleep    20 ms
    Sleep    40 ms
Outer
    Should Be Equal    actual    expected

*** Test Cases ***
Repeated
    [Tags]    positive
    Repeat Pair
    IF    True
        Repeat Keyword    2 times    No Operation
    END
Repeated
    [Tags]    positive
    No Operation
Assertion
    [Tags]    negative
    Outer
    Log    not reached
Skipped
    [Tags]    negative
    No Operation
    Skip    explicit skip
    Log    not reached
Runtime
    [Tags]    negative
    Observe Status    \${url}
    Evaluate    1 / 0
Excluded
    Fail    tag filter did not apply
`);
  await writeFile(join(dir,'variables.py'), 'url = '+JSON.stringify('http://127.0.0.1:'+server.address().port+'/observed')+'\n');
  // Keep the genuine native XML for an independent comparison with the saved KPI rows.
  const wrapper=join(dir,'robot-with-receipt.cjs');
  await writeFile(wrapper,`#!${process.execPath}
const {spawnSync}=require('node:child_process'), fs=require('node:fs'), path=require('node:path');
const args=process.argv.slice(2), proc=spawnSync(process.env.MINIPERF_TEST_ROBOT,args,{stdio:'inherit'});
if(proc.error) throw proc.error;
const native=path.join(args[args.indexOf('--outputdir')+1],'output.xml');
if(fs.existsSync(native)) fs.copyFileSync(native,'native.xml');
process.exitCode=proc.status;
`,{mode:0o700});
  const config={settings:{'artifacts-dir':artifacts,captureErrorBodies:true},modules:{robot:{command:wrapper}},
    execution:[{executor:'robot',scenario:'keywords','scenario-id':identity.scenarioId}],
    scenarios:{keywords:{script:'suites',tags:'positive,negative',variables:'variables.py'}},
    reporting:[{module:'junit-xml','filename':join(dir,'cases.xml')}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(config));
  await assert.rejects(exec(process.execPath,[cli,'-n','--quiet','run.json'],{cwd:dir}),error=>error.code===1);
  const native=await readFile(join(dir,'native.xml'),'utf8'), cases=readRobotCases(native);
  assert.deepEqual(hits,['/observed'],cases.map(c=>c.label+' '+(c.message??'')).join('\n'));
  assert.equal(cases.length,5);
  assert.deepEqual(cases.map(item=>item.status),['passed','passed','failed','skipped','failed']);
  assert.deepEqual(cases.map(item=>item.failureKind),[undefined,undefined,'assertion',undefined,'unknown']);
  const skipped=cases[3].steps;
  assert.deepEqual(skipped.map(step=>step.status),['passed','skipped','not-run']);
  assert.equal(cases[0].label,cases[1].label);
  assert.equal(cases[0].label,'Suites.Keywords::Repeated');
  const xml=await readFile(join(dir,'cases.xml'),'utf8');
  assert.match(xml,/tests="5" errors="0" failures="2" skipped="1"/);
  const names=await readdir(artifacts);
  const file=prefix=>join(artifacts,names.find(name=>name.startsWith(prefix)));
  const kpis=(await readFile(file('maxoperf-kpis.'),'utf8')).trim().split('\n').map(JSON.parse);
  const keys=(kind,outcome)=>kpis.filter(row=>row.label!=='COMBINED' && row.sample_kind===kind && row.outcome===outcome);
  const transactionCount=keys('transaction','all').reduce((n,row)=>n+row.throughput,0);
  assert.equal(transactionCount,4);
  const rows=keys('step','all'), stepCount=rows.reduce((n,row)=>n+row.throughput,0);
  assert.equal(stepCount,12);
  assert.ok(rows.every(row=>row.scenario_id===identity.scenarioId && row.scenario_ref===identity.scenarioRef && row.executor==='robot'));
  const check=(stepLabel,outcome,count)=>{
    const rows=keys('step',outcome).filter(row=>row.step_label===stepLabel);
    assert.equal(rows.reduce((n,row)=>n+(row.count ?? row.throughput),0),count);
  };
  check('Outer','failed_assertion',1);
  check('Outer > Should Be Equal','failed_assertion',1);
  check('Repeat Keyword > No Operation','passed',2);
  check('Log','all',0);
  check('Skip','all',0);
  assert.equal(keys('step','failed_error_code').length,0);
  const sleeps=cases[0].steps.filter(step=>step.label==='Repeat Pair > Sleep');
  const sleepRows=keys('step','passed').filter(row=>row.step_label==='Repeat Pair > Sleep');
  const nativeSleeps=[...native.matchAll(/<kw name="Sleep"[^>]*>[\s\S]*?<status status="PASS" start="([^"]+)" elapsed="([^"]+)"/g)];
  assert.equal(nativeSleeps.length,2);
  assert.deepEqual(sleeps.map(step=>[step.timestampMs,step.elapsedMs]),
    nativeSleeps.map(([,start,seconds])=>[Date.parse(start),Number(seconds)*1000]));
  for (const row of sleepRows) {
    const matched=sleeps.filter(s=>Math.floor(s.timestampMs/1000)===row.timestamp);
    assert.equal(row.count,matched.length);
    assert.ok(Math.abs(row.sum_rt_ms-matched.reduce((sum,s)=>sum+s.elapsedMs,0))<0.001);
  }
  assert.equal(sleepRows.reduce((n,row)=>n+row.count,0),2);
  const inspect=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts,'--show-evidence'])).stdout);
  assert.equal(inspect.summary.count,4);
  assert.equal(inspect.summary.knownFailures,2);
  assert.deepEqual(inspect.evidence,[]);
  assert.equal(kpis.filter(row=>row.sample_kind==='request').length,0);
  if(process.env.MINIPERF_ROBOT_RECEIPT) await writeFile(process.env.MINIPERF_ROBOT_RECEIPT,JSON.stringify({
    generator:/generator="([^"]+)"/.exec(native)[1],caseStatuses:cases.map(item=>item.status),transactionCount,stepCount,
    knownTransactionFailures:inspect.summary.knownFailures,repeatedSleepMs:sleeps.map(step=>step.elapsedMs),loopbackResponses:[503],evidenceCount:inspect.evidence.length,
  },null,2)+'\n');
});
