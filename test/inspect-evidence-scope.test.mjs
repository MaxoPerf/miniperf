import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile, writeFile, rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {loadInspection} from '../dist/inspect.js';
import {selectTransactionEvidence} from '../dist/selected-evidence.js';

const cli = fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const pty = fileURLToPath(new URL('fixtures/terminal-scope-pty.py',import.meta.url));
const browserFixture = fileURLToPath(new URL('fixtures/inspect-manifest/',import.meta.url));
const captured = JSON.parse(await readFile(join(browserFixture,'maxoperf-error-bodies.browser.json'),'utf8'))[0];
const http = 'failed_error_code', assertion = 'failed_assertion';

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(),'inspect-evidence-scope-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const kpis = [], errors = [], evidence = [];
  const identity = {schema_version:1,timestamp:1000,scenario_id:'cart',scenario_ref:'checkout',executor:'browser'};
  function label(name, outcomes) {
    const total = Object.values(outcomes).reduce((a,b)=>a+b,0);
    for (const [outcome,count] of Object.entries({all:total,...outcomes})) {
      kpis.push({...identity,source_kind:'kpi',sample_kind:'transaction',step_label:'',label:name,outcome,count,
        sum_rt_ms:count*10,sumsq_rt_ms:count*100,min_rt_ms:10,max_rt_ms:10,rt_hist:{10:count}});
    }
  }
  function error(label, errorType, responseCode, responseMessage) {
    errors.push({...identity,source_kind:'error',aggregation:'1s',label,errorType,responseCode,responseMessage,sample_count:1});
  }
  function capture(label, code, message, marker, extra = {}) {
    evidence.push({...captured,scenario_id:'cart',scenario_ref:'checkout',executor:'browser',sample_label:label,label_id:label,
      response_code:code,response_message:message,error_key:marker,response:{...captured.response,body_text:marker},...extra});
  }
  label('shared',{[http]:2,[assertion]:2});
  label('assert-only',{[assertion]:1});
  label('other',{[http]:1});
  label('pass-only',{passed:1});
  kpis.push({...kpis[0],label:'legacy',count:1,sum_rt_ms:10,sumsq_rt_ms:100,rt_hist:{10:1}});
  error('shared','error','503','timeout');
  error('shared','assertion','200','missing field');
  error('shared','error','500','same');
  error('shared','assertion','500','same');
  error('assert-only','assertion','200','body invalid');
  error('other','error','410','gone');
  capture('shared','503','timeout','HTTP-EXACT');
  capture('shared','200','missing field','ASSERT-EXACT');
  capture('shared','500','same','AMBIGUOUS');
  capture('shared','503','child exchange','UNMATCHED');
  capture('shared','410','gone','CROSS-LABEL');
  capture('assert-only','503','child exchange','ASSERT-RELATED');
  capture('other','410','gone','OTHER-EXACT');
  capture('pass-only','503','timeout','PASSED-ONLY');
  capture('legacy','503','timeout','UNKNOWN-COHORT');
  capture(null,'503','timeout','MISSING-LABEL',{label_id:'unlabeled'});
  capture('shared','503','timeout','WRONG-REF',{scenario_ref:'another'});
  capture('shared','503','timeout','WRONG-EXECUTOR',{executor:'other'});
  capture('shared','503','timeout','WRONG-ID',{scenario_id:'other'});
  capture('shared','503','timeout','WRONG-LABEL-ID',{label_id:'lbl-0000000000'});
  for (const [name,data] of [['kpis',kpis],['errors',errors]]) {
    await writeFile(join(dir,'maxoperf-'+name+'.ldjson'),data.map(row=>JSON.stringify(row)).join('\n')+'\n');
  }
  await writeFile(join(dir,'maxoperf-error-bodies.fixture.json'),JSON.stringify(evidence));
  return dir;
}

function read(dir, filter, plain) {
  const result = spawnSync(process.execPath,[cli,'inspect',dir,'--show-evidence','--filter='+filter,...(plain?['--plain']:[])],
    {encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr);
  return plain ? result.stdout.split('\n').filter(line => line.startsWith('{')).map(line=>JSON.parse(line)) : JSON.parse(result.stdout).evidence;
}

function screen(dir, filter, actions) {
  const result = spawnSync('python3',[pty,process.execPath,cli,'inspect',dir,'--show-evidence','--filter='+filter],
    {encoding:'utf8',env:{...process.env,NO_COLOR:'1'},input:JSON.stringify({size:[160,48],actions}),timeout:30000});
  assert.equal(result.status,0,result.stderr);
  return JSON.parse(result.stdout);
}

test('inspection selects evidence by exact error pair and failed class within the same label', async t => {
  const dir = await fixture(t);
  const expected = {
    [http]:[['HTTP-EXACT','error_group'],['OTHER-EXACT','error_group']],
    [assertion]:[['ASSERT-EXACT','error_group'],['ASSERT-RELATED','related_sample']],
    passed:[],
  };
  expected.all = [expected[http][0],...expected[assertion],expected[http][1]];
  for (const [filter,pairs] of Object.entries(expected)) for (const plain of [false,true]) {
    assert.deepEqual(read(dir,filter,plain).map(item=>[item.response.body_text,item.evidence_match]),pairs);
  }
  for (const filter of [http,assertion]) {
    const [first,second] = expected[filter];
    const frames = screen(dir, filter, [
      {expect:['SAVED']},
      {key:'e',expect:[first[0],'Matching error group']},
      {key:'r',expect:[second[0],second[1]==='error_group'?'Matching error group':'Related sample']},
      {key:'r',expect:[first[0],'Matching error group']},
    ]);
    for (const frame of frames) assert.doesNotMatch(frame,/AMBIGUOUS|UNMATCHED|CROSS-LABEL|WRONG-/);
  }
});

test('recorded browser child 503 retains all three related assertion captures in JSON, plain and PTY', () => {
  for (const plain of [false,true]) {
    assert.deepEqual(read(browserFixture,assertion,plain).map(item=>[item.role,item.evidence_match]),
      [['first','related_sample'],['last','related_sample'],['last_n','related_sample']]);
  }
  screen(browserFixture,assertion,[
    {expect:['SAVED']},{key:'j',expect:['Selected scenario / checkout']},
    {key:'e',expect:['Related sample · first','catalog unavailable']},
    {key:'r',expect:['Related sample · last:','catalog unavailable']},
    {key:'r',expect:['Related sample · last_n','catalog unavailable']},
  ]);
});


test('checking repeated retained roles scans each label population once per selection', async () => {
  const {aggregate,evidence} = await loadInspection(browserFixture);
  const snapshot = aggregate.snapshot.bind(aggregate);
  let queries = 0;
  aggregate.snapshot = filter => { queries++; return snapshot(filter); };
  assert.equal(selectTransactionEvidence(aggregate,evidence.slice(0,1),assertion).length,1);
  const oneRole = queries;
  assert.ok(oneRole > 0);
  queries = 0;
  assert.equal(selectTransactionEvidence(aggregate,evidence,assertion).length,3);
  assert.equal(queries,oneRole);
  assert.ok(evidence.every(item => !Object.hasOwn(item,'evidence_match')));
});
