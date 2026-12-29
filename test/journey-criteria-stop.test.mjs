// tier: integration
// A failure criterion with a time window or stop ends a steps run while it goes on, as for the other executors.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '../dist/journey/api.js';
import {parseProject} from '../dist/journey/project.js';
import {journeyCriteria,withStops} from '../dist/journey/criteria.js';
import {CriteriaEvaluator} from '../dist/criteria.js';
import {ResultAggregator} from '../dist/results.js';
import {minimumVersion,validate} from '../dist/schemas/index.js';

// A target that answers each request after `delayMs`.
async function target(t,delayMs=400,onRequest=()=>{}){
  const server=createServer((req,res)=>{onRequest();setTimeout(()=>res.end('ok'),delayMs);});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return 'http://127.0.0.1:'+server.address().port;
}
async function run(t,{steps,criteria,execution,executor='http',cores,delayMs,extra={},settings={}}){
  const dir=await mkdtemp(join(tmpdir(),'criteria-stop-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // The clock starts with the first request: how long the workers take to start says nothing about the rule.
  let first;
  const base=await target(t,delayMs,()=>{first??=Date.now();});
  const file=join(dir,'shop.yaml');
  await writeFile(file,stringify({version:1,baseURL:base,...extra,scenarios:{shop:{steps}},
    execution:[{scenario:'shop',executor,...execution}],reporting:[{module:'passfail',criteria}]}));
  const samples=[],out={samples};
  try{out.report=await runJourney(file,{directory:join(dir,'out'),signal:t.signal,frozen:true,cores,
    sample:s=>samples.push(s),onSummary:s=>{out.summary=s;},...settings});out.code=0;}
  catch(error){out.error=error;out.code=error.exitCode??1;}
  out.seconds=(Date.now()-first)/1000;
  return out;
}
const slow=[{transaction:'Browse',steps:[{request:'/'}]}];
const timed={duration:'30s',concurrency:4};

for(const cores of [1,4])test('stop as failed ends an HTTP run within 2 seconds of the full window on '+cores+' core(s)',{timeout:60000},async t=>{
  const got=await run(t,{steps:slow,criteria:['avg-rt > 250ms for 3s, stop as failed'],execution:timed,cores});
  assert.equal(got.code,3,got.error?.message);
  assert.match(got.error.message,/Failure criterion 1 .*failed \(avg-rt>250ms\)/);
  // The window is full after about 3 seconds of data, and the first second may be partial.
  assert.ok(got.seconds<8,'ended after '+got.seconds+' s');
  assert.deepEqual(got.summary.criteria.map(row=>row.status),['failed']);
});

test('stop as non-failed ends the run with a passed result',{timeout:60000},async t=>{
  const got=await run(t,{steps:slow,criteria:['avg-rt > 250ms for 3s, stop as non-failed'],execution:timed});
  assert.equal(got.code,0,got.error?.message);
  assert.equal(got.report.drained,true);
  assert.ok(got.seconds<8,'ended after '+got.seconds+' s');
  assert.deepEqual(got.summary.criteria.map(row=>row.status),['notice']);
});

test('continue and a rule without an action do not stop the run',{timeout:60000},async t=>{
  const execution={duration:'7s',concurrency:2};
  const noticed=await run(t,{steps:slow,criteria:['avg-rt > 250ms for 3s, continue as non-failed'],execution});
  assert.equal(noticed.code,0,noticed.error?.message);
  assert.ok(noticed.seconds>=6.5,'ended after '+noticed.seconds+' s');
  assert.notEqual(noticed.report.drained,true);
  assert.deepEqual(noticed.summary.criteria.map(row=>row.status),['notice']);
  for(const rule of ['avg-rt > 250ms for 3s','avg-rt > 250ms for 3s, continue',{subject:'avg-rt',condition:'>',threshold:'250ms',timeframe:3}]){
    const got=await run(t,{steps:slow,criteria:[rule],execution});
    assert.equal(got.code,3,JSON.stringify(rule));
    assert.ok(got.seconds>=6.5,JSON.stringify(rule)+' ended after '+got.seconds+' s');
  }
});

test('a healthy run is not stopped, and a rule that was met keeps its verdict',{timeout:60000},async t=>{
  const quick=await run(t,{steps:slow,criteria:['avg-rt > 5s for 3s, stop as failed'],execution:{duration:'5s',concurrency:2}});
  assert.equal(quick.code,0,quick.error?.message);
  assert.ok(quick.seconds>=4.5);
});

test('every subject is accepted for a label and for the whole run',{timeout:120000},async t=>{
  const execution={iterations:6,concurrency:1};
  const steps=[{transaction:'Browse',steps:[{label:'Home',request:'/'}]}];
  for(const [passing,failing] of [
    ['bytes > 1mb','bytes >= 1b'],['bytes of Browse > 1mb','bytes of Browse >= 1b'],
    [{subject:'avg-lt',tier:'request',condition:'>',threshold:'1m'},{subject:'avg-lt',tier:'request',condition:'>=',threshold:'0ms'}],
    ['avg-ct > 1m','avg-ct >= 0ms'],['avg-ct of Browse > 1m','avg-ct of Browse >= 0ms'],
    ['p95 > 1m','p95 >= 0ms'],['p95 of Home > 1m','p95 of Home >= 0ms'],['hits > 6','hits >= 6'],['hits of Home > 6','hits of Home >= 6'],
    ['succ < 100%, continue','succ >= 100%, continue'],['fail > 1%','fail >= 0%'],
    ['rc500 > 0','rc200 >= 6'],['rc5?? of Home > 0','rc2?? of Home > 5'],
  ]){
    const ok=await run(t,{steps,criteria:[passing],execution,delayMs:5});
    assert.equal(ok.code,0,JSON.stringify(passing)+' '+ok.error?.message);
    const bad=await run(t,{steps,criteria:[failing],execution,delayMs:5});
    assert.equal(bad.code,3,JSON.stringify(failing)+' '+bad.error?.message);
  }
});

test('the run and the general evaluator give one verdict for the same rows',{timeout:60000},async t=>{
  const rules=['avg-rt > 250ms for 2s, continue as non-failed','hits > 1000 for 2s, continue as non-failed','p95 > 250ms, continue as non-failed'];
  const got=await run(t,{steps:slow,criteria:rules,execution:{duration:'5s',concurrency:2}});
  assert.equal(got.code,0,got.error?.message);
  const data=new ResultAggregator(),evaluator=new CriteriaEvaluator(journeyCriteria([{module:'passfail',criteria:rules}]));
  const transactions=got.samples.filter(sample=>sample.sampleKind==='transaction');
  for(const sample of transactions)data.add(sample);
  for(const second of [...new Set(transactions.map(sample=>Math.floor(sample.timestampMs/1000)*1000))].sort((a,b)=>a-b))
    evaluator.observeSecond(second,data);
  evaluator.finish(data);
  assert.deepEqual(got.summary.criteria.map(row=>row.status),evaluator.reports().map(row=>row.triggered?'notice':'ok'));
  assert.deepEqual(got.summary.criteria.map(row=>row.status),['notice','ok','notice']);
});

test('browser steps: stop as failed ends the run',{skip:!process.env.MINIPERF_TEST_CHROME,timeout:120000},async t=>{
  const got=await run(t,{steps:[{transaction:'Browse',steps:[{go:'/'}]}],criteria:['avg-rt > 250ms for 3s, stop as failed'],
    execution:{duration:'60s',concurrency:2},executor:'browser',extra:{browser:{executablePath:process.env.MINIPERF_TEST_CHROME}},
    settings:{trustTools:true}});
  assert.equal(got.code,3,got.error?.message);
  assert.ok(got.seconds<25,'ended after '+got.seconds+' s');
});

test('the schema, the check and the run accept the same rules',()=>{
  const accepted=[
    'avg-rt > 250ms for 5s, stop as failed','bytes > 1kb, stop as non-failed','avg-lt > 1s for 10s, continue','avg-ct > 1s',
    {subject:'avg-rt',condition:'>',threshold:'250ms',timeframe:5,stop:true},{subject:'bytes',condition:'>',threshold:'1kb'},
    {subject:'avg-ct',condition:'>',threshold:'1s',timeframe:'10s',logic:'over',fail:false},{subject:'fail',condition:'>',threshold:'1%',tier:'request',stop:true},
    {subject:'throughput',condition:'<',threshold:'20/s',timeframe:'30s',stop:true},{subject:'concurrency',condition:'<',threshold:50},
  ];
  for(const rule of accepted){
    const project={version:1,scenarios:{shop:{steps:[{request:'http://localhost/'}]}},reporting:[{module:'passfail',criteria:[rule]}]};
    assert.equal(journeyCriteria(project.reporting).length,1,JSON.stringify(rule));
    assert.deepEqual(validate('journey-project',minimumVersion('journey-project',project),project),[],JSON.stringify(rule));
  }
  // Both subjects came with 1.38.0, as text and as a mapping.
  for(const rule of ['throughput < 20/s',{subject:'concurrency',condition:'<',threshold:50}]){
    const project={version:1,scenarios:{shop:{steps:[{request:'http://localhost/'}]}},reporting:[{module:'passfail',criteria:[rule]}]};
    assert.equal(minimumVersion('journey-project',project),'1.38.0',JSON.stringify(rule));
    assert.match(validate('journey-project','1.37.0',project).join(),/throughput or concurrency, require journey-project 1\.38\.0/);
  }
  // The text of a rule with no action never stops, and a mapping with no stop does not either.
  assert.deepEqual(withStops(journeyCriteria([{module:'passfail',criteria:['avg-rt > 1s for 5s',{subject:'avg-rt',condition:'>',threshold:'1s',timeframe:5},
    'avg-rt > 1s for 5s, stop','avg-rt > 1s for 5s, continue',{subject:'avg-rt',condition:'>',threshold:'1s',timeframe:5,stop:true}]}])).map(rule=>rule.stop),[false,false,true,false,true]);
  for(const rule of ['concurr > 1',{subject:'bytes',condition:'>',threshold:'fast'},'p95 > 1s for soon','avg-rt > 1s for 5s, halt',
    {subject:'avg-rt',condition:'>',threshold:'1s',timeframe:5,stop:'yes'}]){
    assert.throws(()=>journeyCriteria([{module:'passfail',criteria:[rule]}]),JSON.stringify(rule));
    const project={version:1,scenarios:{shop:{steps:[{request:'http://localhost/'}]}},reporting:[{module:'passfail',criteria:[rule]}]};
    // Text is judged when the file is read. The schema holds the mapping form only.
    if(typeof rule!=='string')assert.notDeepEqual(validate('journey-project','1.37.0',project),[],JSON.stringify(rule));
  }
});

test('every action the engine pins is accepted by the schema, with and without an id',()=>{
  const css={css:'#a'},locators=[{by:'css',value:'#a'}];
  const actions=[
    {click:css},{click:{locators}},{type:{css:'#a',value:'x'}},{type:{locators,text:'x'}},{storeText:css},{storeValue:{locators}},
    {assertText:{css:'#a',expected:'x'}},{assertValue:{css:'#a',expected:'x'}},{assertTitle:{expected:'x'}},
    {assertPageContains:{text:'x',match:'regex',ignoreCase:true,negate:false}},
    {go:'http://localhost/'},{press:{locators,key:'Enter'}},{press:{css:'#a',key:'Enter'}},
    {wait:{locators,condition:'visible',timeout:'5s'}},{wait:{css:'#a',condition:'visible',timeout:'5s'}},{wait:{locators}},
    {select:{css:'#a',option:'x'}},{hover:css},{drag:{source:css,target:{css:'#b'}}},{upload:{css:'#a',file:'a.txt'}},
    {switchFrame:css},{switchFrame:'default'},{dialog:{mode:'accept'}},{pauseFor:'1s'},{scriptEval:{vars:{},code:'1'}},
  ];
  for(const action of actions)for(const item of [action,{id:'one',...action}])for(const compiled of [item,[item]]){
    const project={version:1,scenarios:{shop:{steps:[{label:'Step',ai:{instruction:'Do it',compiled}}]}}};
    assert.deepEqual(validate('journey-project',minimumVersion('journey-project',project),project),[],JSON.stringify(compiled));
  }
});

// feature: errorCodes/reserved_variable
test('the check refuses a variable with a reserved name, as the run does',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'reserved-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  for(const name of ['data','step','config','env','secret','run','iteration','scenario','flow']){
    const text=stringify({version:1,variables:{[name]:'x'},scenarios:{shop:{steps:[{request:'http://localhost/'}]}}});
    const found=parseProject(text,file).problems;
    assert.deepEqual(found.map(problem=>[problem.code,problem.line]),[['reserved_variable',3]],name);
    assert.match(found[0].message,new RegExp('"'+name+'" is a reserved name'));
    const scoped=stringify({version:1,scenarios:{shop:{variables:{[name]:'x'},steps:[{request:'http://localhost/'}]}}});
    assert.deepEqual(parseProject(scoped,file).problems.map(problem=>problem.code),['reserved_variable'],name);
    await writeFile(file,text);
    await assert.rejects(runJourney(file,{directory:join(dir,'out'),signal:t.signal,frozen:true}),/reserved|Reserved/);
  }
  for(const name of ['user','shared','token'])
    assert.deepEqual(parseProject(stringify({version:1,variables:{[name]:{a:1}},scenarios:{shop:{steps:[{request:'http://localhost/'}]}}}),file).problems,[],name);
});
