// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {ResultAggregator} from '../dist/results.js';
import {CriteriaEvaluator} from '../dist/criteria.js';
import {criteriaResults} from '../dist/run-criteria.js';
import {validate} from '../dist/schemas/index.js';

const secret = 'fixture-secret-value';
const sample = (outcome, label = 'Home', elapsedMs = 600) => ({timestampMs:1000,scenarioId:'s',executor:'x',label,sampleKind:'transaction',outcome,elapsedMs,bytes:2048});
function judged(rules, outcomes = ['passed','passed','failed_error_code']) {
  const data = new ResultAggregator();
  for (const outcome of outcomes) data.add(sample(outcome));
  const evaluator = new CriteriaEvaluator(rules);
  evaluator.finish(data);
  return evaluator.reports();
}
const withEnv = (values, run) => {
  const before = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  try { return run(); } finally { for (const [key, value] of Object.entries(before)) value === undefined ? delete process.env[key] : process.env[key] = value; }
};

test('reports carry the rule as written, for a mapping, as text and with only the required keys',()=>{
  const [mapped] = new CriteriaEvaluator([{subject:'p95',condition:'>',threshold:'500ms',label:'Home',logic:'within',timeframe:'10s'}]).reports();
  assert.deepEqual(mapped.written,{subject:'p95',condition:'>',threshold:'500ms',label:'Home',logic:'within',timeframe:'10s'});
  const [text] = new CriteriaEvaluator(['p95 of Home>500ms within 10s']).reports();
  assert.deepEqual(text.written,mapped.written);
  const [plain] = new CriteriaEvaluator([{subject:'fail',condition:'>',threshold:0}]).reports();
  assert.deepEqual(plain.written,{subject:'fail',condition:'>',threshold:'0'});
  assert.ok(!('label' in plain.written) && !('logic' in plain.written) && !('timeframe' in plain.written));
});

test('a label is in the report only for a labelled rule, and the limit is in the unit of the value',()=>{
  const reports = judged(['hits > 100','p95 of Home > 500ms','fail > 10%','bytes > 1kb']);
  assert.deepEqual(reports.map(row => 'label' in row),[false,true,false,false]);
  assert.deepEqual(reports.map(row => [row.unit,row.threshold]),[['count',100],['s',0.5],['%',10],['bytes',1024]]);
  const [hits,p95,fail,bytes] = reports;
  assert.equal(hits.actual,3);
  assert.ok(Math.abs(p95.actual - 0.6) < 0.001 && p95.triggered);
  assert.ok(Math.abs(fail.actual - 100 / 3) < 0.001 && fail.triggered);
  assert.ok(bytes.actual > 1024 && bytes.triggered);
});

test('every outcome is mapped from the line the terminal shows',()=>{
  const base = {rule:'r',threshold:1,unit:'count',actual:0,unavailable:false,triggered:false,fail:true};
  const rows = [
    {...base,triggered:true},
    {...base,triggered:true,fail:false},
    {...base},
    {...base,unavailable:true,actual:null,missingLabel:'x'},
    {...base,unavailable:true,actual:null,missingLabel:'x',skipped:true},
  ];
  const out = criteriaResults(rows,{finished:true});
  assert.deepEqual(out.map(row => [row.rule,row.outcome,row.fail]),[[1,'breached',true],[2,'breached',false],[3,'ok',true],[4,'no-data',true],[5,'skipped',true]]);
  assert.deepEqual(validate('criteria-results','1.0.0',{schema_version:'1.0.0',criteria:out}),[]);
});

test('a rule that was not judged is skipped, a rule that triggered stays breached',()=>{
  const base = {rule:'r',threshold:1,unit:'count',actual:0,unavailable:false,triggered:false,fail:true};
  const out = criteriaResults([{...base},{...base,triggered:true},{...base,unavailable:true,actual:null}],{finished:false});
  assert.deepEqual(out.map(row => row.outcome),['skipped','breached','skipped']);
  const journey = criteriaResults([{...base,unavailable:true,actual:null}],{finished:false,journey:true});
  assert.equal(journey[0].outcome,'skipped');
});

test('monitoring rows keep their number, have no written rule and need a limit',()=>{
  const monitor = {rule:'cpu',position:{rule:3},policy:'fail',triggered:true,fail:true,unavailable:false,breach:{threshold:80}};
  const out = criteriaResults([monitor,{...monitor,position:{rule:4},breach:undefined}],{finished:true,journey:true});
  assert.equal(out.length,1);
  assert.deepEqual(out[0],{rule:3,text:'cpu',outcome:'breached',fail:true,actual:null,threshold:80,unit:'count'});
});

test('text and label are redacted first and then cut to 200 characters',()=>{
  const label = 'L'.repeat(190) + secret + 'tail';
  withEnv({MINIPERF_REDACT_ENV:'FIXTURE_SECRET',FIXTURE_SECRET:secret},()=>{
    const [row] = judged([{subject:'hits',condition:'>',threshold:'1',label}],['passed']);
    const [out] = criteriaResults([{...row,rule:row.rule}],{finished:true});
    assert.equal([...out.text].length,200);
    assert.equal([...out.label].length,200);
    assert.ok(out.text.endsWith('**') && !out.text.includes(secret.slice(0,6)));  // the mask straddles the cut, the secret never does
    assert.ok(!JSON.stringify(out).includes(secret.slice(0,6)));
    assert.equal(out.written.label.length,200);
    const [named] = criteriaResults([{rule:'a '+secret,threshold:1,unit:'count',actual:null,triggered:false,fail:true,written:{subject:'hits',condition:'>',threshold:secret}}],{finished:true});
    assert.equal(named.text,'a ********');
    assert.equal(named.written.threshold,'********');
  });
});

test('the message of a rule is never in the rows',()=>{
  const rows = criteriaResults(judged([{subject:'fail',condition:'>',threshold:0,message:secret}]),{finished:true});
  assert.ok(!JSON.stringify(rows).includes(secret));
  assert.equal(rows.length,1);
});

test('the schema accepts the fixture and refuses extra or oversized values',async()=>{
  const [{value}] = JSON.parse(await readFile('schemas/fixtures/criteria-results.json','utf8'));
  assert.deepEqual(validate('criteria-results','1.0.0',value),[]);
  const first = value.criteria[0];
  const bad = changes => ({...value,criteria:[{...first,...changes},...value.criteria.slice(1)]});
  for (const broken of [{...value,message:secret},bad({message:secret}),bad({outcome:'x'}),bad({written:{...first.written,extra:'x'}}),
    bad({text:'t'.repeat(201)}),bad({threshold:undefined}),bad({rule:0}),bad({unit:'ms'})])
    assert.ok(validate('criteria-results','1.0.0',broken).length,JSON.stringify(broken).slice(0,80));
});
