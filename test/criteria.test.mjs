// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultAggregator } from '../dist/results.js';
import { CriteriaEvaluator, criterionConfig, parseCriterion } from '../dist/criteria.js';
import { RunCriteria } from '../dist/run-criteria.js';
import { criterionLines } from '../dist/journey/failures.js';
const sample=(outcome,elapsedMs=10)=>({timestampMs:1000,scenarioId:'s',executor:'x',label:'checkout',sampleKind:'transaction',outcome,elapsedMs});
function population(outcomes, timestampMs=1000) { const result=new ResultAggregator(); for(const outcome of outcomes) result.add({...sample(outcome), timestampMs}); return result; }

test('cumulative criterion evaluates the complete unfiltered population at finish',()=>{
 const a=population([...Array(19).fill('passed'),'failed_error_code']);
 const c=new CriteriaEvaluator(['fail>4%']);
 assert.equal(c.observeSecond(1000,a).failed,false);
 assert.equal(a.snapshot({outcome:'passed'}).count,19);
 const result=c.finish(a); assert.equal(result.failed,true); assert.equal(result.shouldStop,true);
 assert.equal(result.triggered.length,1);
});
test('closed second prevents premature sample trigger and handles live windows',()=>{
 const first=population(['failed_error_code',...Array(19).fill('passed')]);
 const c=new CriteriaEvaluator(['fail>50% for 1s, stop as non-failed']);
 assert.equal(c.observeSecond(1000,first).shouldStop,false);
 const second=population(['failed_error_code'],2000);
 // each call represents a completed second, not one arrival from an open second
 assert.equal(c.observeSecond(2000,second).shouldStop,true);
 assert.equal(c.state().failed,false);
 assert.throws(()=>c.observeSecond(2000,second),/increasing/);
});
test('within sums count metrics and over requires a full window',()=>{
 const one=population(['passed','passed']);
 const c=new CriteriaEvaluator(['hits>=4 within 2s, continue as failed','hits>=4 over 2s, continue as non-failed']);
 assert.equal(c.observeSecond(1000,one).triggered.length,0);
 const state=c.observeSecond(2000,population(['passed','passed'],2000));
 assert.equal(state.triggered.length,2); assert.equal(state.failed,true); assert.equal(state.shouldStop,false);
});
test('parses time and bytes and refuses unsupported or absent measurements',()=>{
 assert.equal(parseCriterion('avg-rt of checkout>100ms for 1m').threshold,0.1);
 assert.equal(parseCriterion('bytes>1kb').threshold,1024);
 assert.throws(()=>parseCriterion('mystery>1'),/subject/);
 const a=population(['passed']);
 const c=new CriteriaEvaluator(['avg-lt>1ms']);
 assert.equal(c.finish(a).triggered.length,0);
 assert.equal(c.state().unavailable.length,1);
});

test('supports compound durations, byte units, and object configuration',()=>{
 assert.equal(parseCriterion('avg-rt>1m30s').threshold,90);
 assert.equal(parseCriterion('bytes>2MiB').threshold,2097152);
 const c=new CriteriaEvaluator([{subject:'fail', condition:'>', threshold:'4%', logic:'for', timeframe:'2s', label:'checkout', stop:false, fail:true}]);
 assert.equal(c.observeSecond(1000,population(['failed_error_code'])).triggered.length,0);
 const state=c.observeSecond(2000,population(['failed_error_code'],2000));
 assert.equal(state.failed,true); assert.equal(state.shouldStop,false);
});

test('reports passing, triggered and unavailable criteria separately',()=>{
 const c=new CriteriaEvaluator(['failure-rate: fail>4%','avg-rt>1s','avg-lt>1ms']);
 c.finish(population(['failed_error_code']));
 assert.deepEqual(c.reports().map(r=>[r.name,r.triggered,r.fail,r.unavailable]),[
  ['failure-rate',true,true,false], ['avg-rt>1',false,true,false], ['avg-lt>0.001',false,true,true],
 ]);
});

test('sustained observations span an absent label and reset on an unavailable measurement', () => {
  const data = new ResultAggregator();
  const evaluator = new CriteriaEvaluator(['avg-ct of checkout>0 for 3s']);
  for (const [second, label, connectMs] of [[1,'checkout',10], [2,'checkout',undefined], [3,'checkout',10], [4,'elsewhere',5], [5,'checkout',10]]) {
    data.add({...sample('passed'), timestampMs: second * 1000, label, connectMs});
    const state = evaluator.observeSecond(second * 1000, data);
    assert.equal(state.unavailable.length, second === 2 || second === 4 ? 1 : 0);
    assert.equal(state.shouldStop, second === 5);
  }
});

test('a measured zero and an absent connect time give different cumulative verdicts', () => {
  for (const connectMs of [0, undefined]) {
    const data = new ResultAggregator();
    data.add({...sample('passed'), connectMs});
    const result = new CriteriaEvaluator(['avg-ct=0']).finish(data);
    assert.equal(result.failed, connectMs === 0);
    assert.equal(result.unavailable.length, connectMs === undefined ? 1 : 0);
  }
});

test('preserves literal labels and response code classes in mappings', () => {
  assert.equal(parseCriterion('hits of checkout>=2').label, 'checkout');
  assert.equal(parseCriterion('hits of checkout >2').label, 'checkout');
  assert.equal(parseCriterion('hits>=2').condition, '>=');
  const data = new ResultAggregator();
  for (const code of ['503','504','200','socket.timeout',']','-']) {
    data.add({...sample('passed'), label:'cart:mobile', responseCode:code});
  }
  for (const [glob, threshold] of [['50[3-4]',2],['[!45]??',1],['socket.*',1],['socket?timeout',1],['[]-]',2],['[9-2]',0],['*[.]timeout',1]]) {
    const evaluator = new CriteriaEvaluator([{subject:`rc${glob}`,label:'cart:mobile',condition:'==',threshold}]);
    assert.equal(evaluator.finish(data).triggered.length, 1, glob);
  }
});

test('normal YAML CLI keeps a labeled inclusive mapping intact', async t => {
  const {mkdtemp, writeFile, rm} = await import('node:fs/promises');
  const {spawnSync} = await import('node:child_process');
  const {tmpdir} = await import('node:os');
  const {join, resolve} = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(),'criterion-yaml-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,cart:mobile,503,unavailable,false\n');
  const base = `execution:
  - executor: external-results-loader
    data-file: input.jtl
reporting:
  - module: passfail
    criteria:
`;
  const yaml = base + `      - subject: "rc50[34]"
        label: cart:mobile
        condition: ">="
        threshold: 1
        message: Failed mobile checkout
`;
  await writeFile(join(dir,'config.yml'),yaml);
  const run = spawnSync(process.execPath,[resolve('dist/cli.js'),'-n','config.yml'],{cwd:dir,env:{...process.env,HOME:dir},encoding:'utf8',timeout:15000});
  assert.equal(run.status,3,run.stdout+run.stderr);
  assert.match(run.stdout+run.stderr,/Failed mobile checkout/);
});

test('the first live stop and the first deferred failure carry their own actions and descriptions', async () => {
  const {RunCriteria} = await import('../dist/run-criteria.js');
  const stops = [];
  const criteria = new RunCriteria({executions:[],services:[],reporting:[{module:'passfail',criteria:[
    'notice: hits>0 for 1s, stop as non-failed',
    'later stop: hits>0 for 1s',
    'avg-rt>5ms for 1s, continue as failed',
  ]}]}, verdict => stops.push([verdict.exitCode,verdict.message]));
  for (const second of [1,2]) {
    criteria.add({...sample('passed'),timestampMs:second*1000});
    criteria.closeSecond(second*1000);
  }
  assert.deepEqual(stops,[[0,'Notice: notice']]);
  assert.throws(()=>criteria.finish(),error=>error.exitCode===3 && error.message==='Failed: avg-rt>5ms for 2 sec');
});

test('not-equal shorthand keeps the complete operator and the measured label',()=>{
  const mapped={subject:'hits',label:'Run list',condition:'!=',threshold:5,stop:false};
  for(const text of ['hits of Run list!=5, continue','hits of Run list != 5, continue'])
    assert.deepEqual(parseCriterion(text),parseCriterion(mapped));
  for(const invalid of ['hits!5','hits!==5','hits of Run list!==5'])
    assert.throws(()=>parseCriterion(invalid));
  assert.throws(()=>parseCriterion({...mapped,condition:'!=='}));
  for(const op of ['=','==','!=']){
    assert.equal(new CriteriaEvaluator(['hits'+op+'5']).finish(population(Array(5).fill('passed'))).failed,op!=='!=');
    assert.equal(new CriteriaEvaluator(['hits'+op+'5']).finish(population(Array(4).fill('passed'))).failed,op==='!=');
  }
});

test('exact count checks compare whole populations including absent labels at finish',async()=>{
  const {RunCriteria}=await import('../dist/run-criteria.js');
  const plan={services:[],executions:[],reporting:[{module:'passfail',criteria:[
    'hits of checkout != 5, continue',
    {subject:'hits',label:'cart',condition:'!=',threshold:5,stop:false},
  ]}]};
  for(const [a,b] of [[5,5],[0,5],[4,5],[6,5],[4,6],[5,4],[5,6]]){
    const rules=new RunCriteria(plan,()=>assert.fail('stopped before the final count'));
    rules.add({...sample('passed'),label:'warm-up'});
    for(let i=0;i<Math.max(a,b);i++){
      const timestampMs=1000*(i+1);
      if(i<a)rules.add({...sample('passed'),timestampMs});
      if(i<b)rules.add({...sample('passed'),timestampMs,label:'cart'});
      rules.closeSecond(timestampMs);
      assert.ok(rules.reports().every(r=>!r.triggered));
    }
    if(a===5&&b===5)rules.finish();
    else assert.throws(()=>rules.finish(),e=>e.exitCode===3&&e.position.rule===(a===5?2:1));
    assert.deepEqual(rules.reports().map(r=>r.triggered),[a!==5,b!==5]);
  }
});

test('a known empty final hit count is zero only for the new comparison',()=>{
  const c=new CriteriaEvaluator(['hits!=0','hits!=5','hits<5','avg-rt!=1s','hits!=5 for 1s']);
  const data=new ResultAggregator();
  assert.equal(c.observeSecond(1000,data).failed,false);
  c.finish(data);
  assert.deepEqual(c.reports().map(r=>[r.triggered,r.unavailable]),[
    [false,false],[true,false],[false,true],[false,true],[false,true],
  ]);
  const live=new CriteriaEvaluator(['hits!=1 for 1s, continue as non-failed']);
  assert.equal(live.observeSecond(1000,population(['passed','passed'])).triggered.length,1);
  assert.equal(live.state().shouldStop,false);
  assert.equal(live.state().failed,false);
});

test('hits != accepts numbers and unitless numeric strings only',()=>{
  const counts={subject:'hits',condition:'!='};
  for(const threshold of ['5000ms','5ms','5s','5m','5h','5d','1m5s','5%']){
    assert.throws(()=>parseCriterion({...counts,threshold}),/unitless/);
    assert.throws(()=>parseCriterion('hits of Run list != '+threshold),/unitless/);
  }
  for(const threshold of [5,'5','5.0'])
    assert.equal(parseCriterion({...counts,threshold}).threshold,5);
  assert.throws(()=>parseCriterion({...counts,threshold:[5]}));
  assert.equal(parseCriterion('hits!=5 for 5s').timeframeSeconds,5);
  assert.equal(parseCriterion('hits<5000ms').threshold,5);
  assert.equal(parseCriterion('p100!=5000ms').threshold,5);
});

test('every shared case parses as written and broken operators fail',async()=>{
  const {readFile}=await import('node:fs/promises');
  const cases=JSON.parse(await readFile(new URL('fixtures/criteria-cases.json',import.meta.url)));
  const wrong=[];
  for(const {text,rule,error} of cases){
    try {
      if(error) assert.throws(()=>parseCriterion(text));
      else assert.deepEqual(parseCriterion(text),parseCriterion(rule));
    } catch { wrong.push(text); }
  }
  assert.deepEqual(wrong,[]);
});

test('quoted labels survive the message and action cuts, and a written action is told apart',()=>{
  const c=parseCriterion('slow: p95 of \'GET /a:b, step 2\'>1s, continue as non-failed');
  assert.deepEqual([c.message,c.label,c.stop,c.fail],['slow','GET /a:b, step 2',false,false]);
  assert.equal(parseCriterion('hits of A -> B>5').label,'A -> B');
  assert.equal(criterionConfig('p95>1s').actionWritten,false);
  assert.equal(criterionConfig('p95>1s, stop').actionWritten,true);
  assert.equal(criterionConfig({subject:'p95',condition:'>',threshold:'1s'}).actionWritten,false);
  assert.equal(criterionConfig({subject:'p95',condition:'>',threshold:'1s',stop:false}).actionWritten,true);
  assert.equal(parseCriterion({subject:'hits',condition:'>',threshold:0,optional:true}).optional,true);
  assert.throws(()=>parseCriterion({subject:'hits',condition:'>',threshold:0,optional:'yes'}),/action/);
});

test('every named percentile is measured, live and replayed',()=>{
  const times=Array.from({length:200},(_,i)=>i+1);
  const rank=level=>times[Math.ceil(level/100*times.length)-1];
  const live=new ResultAggregator(), replayed=new ResultAggregator();
  for(const elapsedMs of times){
    live.add(sample('passed',elapsedMs));
    replayed.addHistorical({...sample('unclassified',elapsedMs)});
  }
  for(const data of [live,replayed]) for(const level of [42,97,99.5]){
    const c=new CriteriaEvaluator([`p${level}>=${rank(level)}ms`,`p${level}<${rank(level)}ms`,`p${level}>0ms for 1s`]);
    c.observeSecond(1000,data);
    c.finish(data);
    assert.deepEqual(c.reports().map(r=>[r.triggered,r.actual,r.unit]),
      [[true,rank(level)/1000,'s'],[false,rank(level)/1000,'s'],[true,rank(level)/1000,'s']],'p'+level);
  }
});

test('reports carry the authored rule, measured value and unit for passed, failed and no-data rules',()=>{
  const c=new CriteriaEvaluator(['p95 of checkout > 500ms','slow: fail>4%',{subject:'bytes',condition:'>',threshold:'1kb'},
    'hits of Nope>0','avg-lt>1ms',"hits of 'a: b'<1 for 2s"]);
  const data=new ResultAggregator();
  data.add({...sample('passed'),bytes:100});
  c.finish(data);
  const rows=c.reports();
  assert.deepEqual(rows.map(r=>[r.rule,r.actual,r.unit,r.triggered,r.unavailable,r.missingLabel]),[
    ['p95 of checkout > 500ms',0.01,'s',false,false,undefined],
    ['fail > 4%',0,'%',false,false,undefined],
    ['bytes > 1kb',100,'bytes',false,false,undefined],
    ['hits of Nope > 0',null,'count',false,true,'Nope'],
    ['avg-lt > 1ms',null,'s',false,true,undefined],
    ["hits of 'a: b' < 1 for 2s",null,'count',false,true,'a: b'],
  ]);
  assert.equal(rows[1].name,'slow');
  assert.equal(rows[0].name,'p95>0.5');
});

test('a windowed rule keeps the value it triggered with, otherwise the last one',()=>{
  const c=new CriteriaEvaluator(['hits>=2 for 1s','hits>=9 for 1s']);
  c.observeSecond(1000,population(['passed','passed']));
  c.observeSecond(2000,population(['passed','passed','passed'],2000));
  assert.deepEqual(c.reports().map(r=>r.actual),[2,3]);
});

// Gatling names the code of a failed request only.
const partly = (known, unknown, timestampMs) => { const result = new ResultAggregator();
  for (const responseCode of known) result.add({...sample('failed_error_code'), timestampMs, responseCode});
  for (let i = 0; i < unknown; i++) result.add({...sample('passed'), timestampMs});
  return result; };

test('a code rule is judged when the requests without a code cannot change the answer', () => {
  const outcome = (rule, known, unknown) => {
    const evaluator = new CriteriaEvaluator([rule]); evaluator.finish(partly(known, unknown, 1000));
    const [{triggered, unavailable}] = evaluator.reports();
    assert.equal(evaluator.unjudged().length, unavailable ? 1 : 0, rule);
    return triggered ? 'breached' : unavailable ? 'no data' : 'ok';
  };
  const codes = ['404', '404'];
  for (const [rule, expected] of [
    ['rc404>0', 'breached'], ['rc404>=2', 'breached'], ['rc404>2', 'no data'], ['rc404>5', 'ok'],
    ['rc404=0', 'ok'], ['rc404=3', 'no data'], ['rc404!=0', 'breached'], ['rc404!=3', 'no data'],
    ['rc404<2', 'ok'], ['rc404<3', 'no data'], ['rc404<=5', 'breached'],
    ['rc404>30%', 'breached'], ['rc404>50%', 'no data'], ['rc2??>0', 'no data'], ['rc2??>3', 'ok'],
  ]) assert.equal(outcome(rule, codes, 3), expected, rule);
  assert.equal(outcome('rc404=2', codes, 0), 'breached', 'complete codes are judged as before');
  assert.equal(outcome('rc2??>0', [], 3), 'no data', 'no code at all');
  assert.equal(outcome('rc500>5', [], 3), 'ok', 'three requests cannot give more than five');
});

test('a windowed code rule fires on known codes, and one second that cannot be judged leaves a rule without data', () => {
  const evaluator = new CriteriaEvaluator(['rc404>0 for 2s', 'rc404>3 over 2s', 'rc2??>0 for 2s', 'rc404>8 for 2s']);
  for (const second of [1000, 2000, 3000]) evaluator.observeSecond(second, partly(second === 3000 ? ['404'] : ['404', '404'], second === 3000 ? 0 : 7, second));
  const state = evaluator.finish(partly(['404'], 1, 1000));
  assert.deepEqual(state.triggered.map(rule => rule.subject + rule.logic), ['rc404for', 'rc404over']);
  assert.deepEqual(evaluator.reports().map(({triggered, unavailable}) => [triggered, unavailable]),
    [[true, false], [true, false], [false, true], [false, true]]);
  assert.deepEqual(evaluator.unjudged(), [
    { rule: 3, text: 'rc2?? > 0 for 2s', seconds: ' in 2 of 3 seconds' },
    { rule: 4, text: 'rc404 > 8 for 2s', seconds: ' in 2 of 3 seconds' }]);
});

test('a rule that fired stays fired when a later second has no data', () => {
  const evaluator = new CriteriaEvaluator(['rc404>0 for 2s']);
  for (const second of [1000, 2000]) evaluator.observeSecond(second, partly(['404'], 1, second));
  evaluator.observeSecond(3000, partly([], 2, 3000));
  evaluator.finish(partly(['404'], 1, 1000));
  assert.deepEqual(evaluator.reports().map(({triggered, unavailable}) => [triggered, unavailable]), [[true, false]]);
});

test('the run warns once for each rule that could not be judged', () => {
  const warnings = [];
  const criteria = new RunCriteria({ services: [], executions: [], reporting: [{ module: 'passfail', criteria: ['rc2??>0, continue as failed', 'rc404>0, continue as failed', 'hits>5'] }] }, () => {}, undefined, text => warnings.push(text));
  criteria.add({...sample('passed'), scenarioRef: 'main'});
  criteria.add({...sample('failed_error_code'), scenarioRef: 'main', responseCode: '404'});
  criteria.closeSecond(1000);
  criteria.scopes.push({ ...criteria.scopes[0], execution: 2, evaluator: new CriteriaEvaluator(['rc2??>0']) });
  assert.throws(() => criteria.finish(), /rc404>0/);
  assert.deepEqual(warnings, ['Criterion 1 (rc2?? > 0) could not be judged: the tool did not report this value for every sample.',
    'Criterion 1 of execution 2 (rc2?? > 0) could not be judged: the tool did not report this value for every sample.']);
});

test('one second without data shows as no data in every report, never as ok', () => {
  const evaluator = new CriteriaEvaluator(['avg-lt>1s for 10s']);
  evaluator.observeSecond(1000, population(['passed']));
  for (const second of [2000, 3000]) { const data = new ResultAggregator(); data.add({...sample('passed'), timestampMs: second, latencyMs: 5}); evaluator.observeSecond(second, data); }
  evaluator.finish(population(['passed']));
  assert.deepEqual(evaluator.reports().map(({unavailable, actual}) => [unavailable, actual]), [[true, null]]);
  for (const journey of [false, true]) assert.equal(criterionLines(evaluator.reports(), {journey})[0].status, 'no data', 'a windowed rule without data fails no run');
  for (const timeframe of [undefined, 0, '0s']) {
    const whole = new CriteriaEvaluator([{subject: 'avg-lt', condition: '>', threshold: '1s', ...(timeframe !== undefined && {timeframe})}]); whole.finish(population(['passed']));
    assert.equal(criterionLines(whole.reports(), {journey: true})[0].status, 'failed', 'a journey fails on a rule for the whole run without data');
  }
});

function traffic(rates){ // requests per second, from second 1
 const data=new ResultAggregator();
 rates.forEach((count,i)=>{for(let n=0;n<count;n++)data.add({...sample('passed'),timestampMs:1000*(i+1)});});
 return data;
}
const judge=(rule,rates,seconds=rates.map((_,i)=>i))=>{
 const data=traffic(rates),c=new CriteriaEvaluator([rule]);
 for(const i of seconds)if(rates[i])c.observeSecond(1000*(i+1),data);
 c.finish(data);
 return c;
};

test('throughput is requests per second in a window, and a second without requests counts as zero',()=>{
 const low=(rate,n)=>Array(n).fill(rate);
 const rule='throughput < 20/s for 30s';
 assert.equal(judge(rule,[...low(19,30),25]).state().triggered.length,1);
 assert.equal(judge(rule,[...low(19,20),...low(25,20)]).state().triggered.length,0);
 // A stall has no samples, so no second of it is ever closed on its own.
 assert.equal(judge('throughput < 1 for 3s',[5,0,0,0,5]).state().triggered.length,1);
 assert.equal(judge('throughput > 4 for 3s',[5,0,0,0,5]).state().triggered.length,0);
 assert.equal(judge('throughput < 3 over 4s',[6,0,0,0,0,6]).state().triggered.length,1);
 assert.equal(judge('throughput >= 6 within 2s',[6,0,6]).state().triggered.length,1);
});

test('throughput without a window is the average of the whole run, ramp included',()=>{
 const rates=[2,0,10];
 assert.equal(judge('throughput == 4/s',rates).reports()[0].actual,4);
 assert.equal(judge({subject:'throughput',condition:'<',threshold:4},rates).state().triggered.length,0);
 const data=traffic(rates);data.rampDurationMs=2000;
 const c=new CriteriaEvaluator(['throughput == 4']);c.finish(data,data.cumulativeStartMs);
 assert.equal(c.state().triggered.length,1);
 const empty=new CriteriaEvaluator(['throughput < 1']);empty.finish(new ResultAggregator());
 assert.equal(empty.state().unavailable.length,1);
});

test('throughput takes a number or a rate per second, and concurrency in a workload file is unchanged',()=>{
 assert.equal(parseCriterion('throughput < 20/s').threshold,20);
 assert.equal(parseCriterion({subject:'throughput',condition:'<',threshold:20.5}).threshold,20.5);
 for(const threshold of ['20ms','20%','20/m','/s',-1])
  assert.throws(()=>parseCriterion({subject:'throughput',condition:'<',threshold}),/throughput takes a number or a rate such as 20\/s\./,String(threshold));
 const data=new ResultAggregator();
 for(const [second,concurrency] of [[1,5],[2,1]])data.add({...sample('passed'),timestampMs:second*1000,concurrency,partitionId:'p'});
 const c=new CriteriaEvaluator(['concurr >= 5','concurrency >= 5']);
 c.observeSecond(1000,data);c.observeSecond(2000,data);c.finish(data);
 assert.deepEqual(c.reports().map(row=>row.actual),[1,1]);
});
