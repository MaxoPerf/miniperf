// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {join} from 'node:path';
import {promisify} from 'node:util';
import {stringify} from 'yaml';
import {CriteriaEvaluator} from '../dist/criteria.js';
import {ResultAggregator} from '../dist/results.js';
import {journeyCriteria,resolveCriteria} from '../dist/journey/criteria.js';
import {parseProject} from '../dist/journey/project.js';
import {inspectFrozenPlan,runJourney} from '../dist/journey/api.js';
import {previewJourneyBundle} from '../dist/journey/exchange.js';
import {catalog,checkCompatibility,inferVersion,minimumVersion,validate} from '../dist/schemas/index.js';

const reporting=[{module:'passfail',criteria:[
  {subject:'p100',label:'Run list',condition:'>=',threshold:'600ms',stop:false},
  {subject:'hits',label:'Run list',condition:'!=',threshold:5,stop:false},
  {subject:'fail',label:'Run list',condition:'>',threshold:0,stop:false},
]}];

test('native cumulative rules use measured transaction data and fail closed on missing labels',()=>{
  const rules=journeyCriteria(reporting);
  for(const [count,ms,failed,expected] of [
    [5,599,false,false], [5,600,false,true], [4,599,false,true],
    [6,599,false,true], [5,599,true,true], [0,0,false,true],
  ]){
    const data=new ResultAggregator();
    for(let i=0;i<count;i++) data.add({
      timestampMs:1000*(i+1), scenarioId:'x', executor:'journey', label:'Run list',
      sampleKind:'transaction', elapsedMs:i===2?ms:10, outcome:failed?'failed_assertion':'passed',
    });
    assert.equal(new CriteriaEvaluator(rules).finish(data).failed,expected);
  }
  assert.equal(new CriteriaEvaluator(rules).finish(new ResultAggregator()).unavailable.length,2);
});

test('criteria schema is versioned and rejects unsupported rules',async()=>{
  const prior=JSON.parse(await readFile('schemas/fixtures/journey-project-1.22.0.json','utf8'))[0].value;
  assert.deepEqual(validate('journey-project','1.22.0',prior),[]);
  assert.deepEqual(validate('journey-project','1.23.0',prior),[]);
  assert.equal(minimumVersion('journey-project',prior),'1.22.0');
  const old=JSON.parse(await readFile('schemas/fixtures/journey-project-1.23.0.json','utf8'))[0].value;
  assert.equal(inferVersion('journey-project',old),'1.23.0');
  assert.deepEqual(validate('journey-project','1.24.0',old),[]);
  const project={...prior,reporting};
  assert.notDeepEqual(validate('journey-project','1.23.0',project),[]);
  assert.deepEqual(validate('journey-project','1.24.0',project),[]);
  assert.notDeepEqual(validate('journey-project','1.22.0',project),[]);
  assert.equal(inferVersion('journey-project',project),'1.24.0');
  assert.equal(minimumVersion('journey-project',project),'1.24.0');
  const exact=reporting[0].criteria[1];
  for(const threshold of ['5','5.0']){
    const valid=[{module:'passfail',criteria:[{...exact,threshold}]}];
    assert.deepEqual(validate('journey-project','1.24.0',{...prior,reporting:valid}),[]);
    assert.doesNotThrow(()=>journeyCriteria(valid));
  }
  for(const criterion of [
    ...['5000ms','5ms','5s','5%'].map(threshold=>({...exact,threshold})),
    {subject:'hits',condition:'!==',threshold:5,stop:false},
    {subject:'hits',condition:'<',threshold:5,stop:false,extra:true},
    {subject:'hits',condition:'<',threshold:'invalid',stop:false},
    {subject:'hits',condition:'<',threshold:'5%',stop:false},
    {subject:'hits',condition:'<',threshold:-1,stop:false},
  ]){
    const invalid=[{module:'passfail',criteria:[criterion]}];
    assert.notDeepEqual(validate('journey-project','1.24.0',{...prior,reporting:invalid}),[]);
    assert.throws(()=>journeyCriteria(invalid));
  }
  assert.throws(()=>journeyCriteria([{module:'passfail',criteria:[
    {subject:'hits',condition:'<',threshold:'invalid',stop:false},
  ]}]));
});

// feature: projectKeys/reporting errorCodes/criterion_target
test('native run evaluates the final criterion verdict',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.criteria-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let seen=0;
  const server=createServer((req,res)=>{seen++;res.end('ok');});
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(dir,'project.yaml');
  const project={
    version:1, execution:[{scenario:'shop',executor:'http',iterations:5}], reporting,
    scenarios:{shop:{steps:[{transaction:'Run list',steps:[
      {request:{url:`http://127.0.0.1:${server.address().port}/`}},
    ]}]}},
  };
  assert.deepEqual(validate('journey-project','1.24.0',project),[]);
  await writeFile(file,stringify(project));
  assert.equal((await inspectFrozenPlan(file,t.signal)).maxWorkers,1);
  assert.ok(previewJourneyBundle(file).revision);
  await runJourney(file,{directory:join(dir,'pass'),signal:t.signal,frozen:true});
  await assert.rejects(runJourney(file,{directory:join(dir,'partial'),signal:t.signal,frozen:true,
    assignment:{partition:{index:0,count:2}}}),/one worker/);
  project.execution[0].iterations=4;
  await writeFile(file,stringify(project));
  await assert.rejects(runJourney(file,{directory:join(dir,'short'),signal:t.signal}),
    e=>e.exitCode===3&&e.position.rule===2&&/criterion 2.*Run list.*hits!=5/.test(e.message));
  // A label nothing can carry is refused before traffic, not judged after the run.
  const cli=promisify(execFile);
  project.reporting=[{module:'passfail',criteria:[{subject:'hits',label:'absent',condition:'!=',threshold:5,stop:false}]}];
  await writeFile(file,stringify(project));
  for(const command of [['check'],['plan'],['compile'],['run','--frozen','--output',join(dir,'absent')]]){
    const before=seen;
    await assert.rejects(cli(process.execPath,[join(process.cwd(),'dist/cli.js'),...command,file]),e=>{
      assert.equal(e.code,1,command.join(' '));
      assert.match(e.stdout+e.stderr,/No step or transaction is named "absent"\. See https/,command.join(' '));
      return true;
    },command.join(' '));
    assert.equal(seen,before);
  }
  // A managed run of a stored project is not stopped: it warns with the position only.
  const warnings=[],manifestPath=join(dir,'manifest.json');
  await writeFile(manifestPath,JSON.stringify({version:1,scenarios:[{executor:'http',executionIndex:0,scenarioRef:'shop',scenarioId:'scn-0000000000',artifactStem:'00-scn-0000000000'}]}));
  await assert.rejects(runJourney(file,{directory:join(dir,'managed'),signal:t.signal,frozen:true,
    assignment:{runId:'run',runnerId:'worker',manifestPath},onWarning:message=>warnings.push(message)}),e=>e.exitCode===3);
  assert.match(warnings[0],/^Project warning criterion_target at line \d+, column \d+\./);
  assert.doesNotMatch(warnings.join(),/absent/);
});

test('every subject passes and fails a run',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.criteria-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>res.end('ok'));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(dir,'project.yaml');
  const run=async(rule,name)=>{
    await writeFile(file,stringify({version:1,execution:[{scenario:'shop',executor:'http',iterations:3}],
      reporting:[{module:'passfail',criteria:[rule]}],
      scenarios:{shop:{steps:[{label:'Get order',request:`http://127.0.0.1:${server.address().port}/`}]}}}));
    try{await runJourney(file,{directory:join(dir,name),signal:t.signal,frozen:true});return 0;}
    catch(error){return error.exitCode??error.message;}
  };
  for(const [index,[passing,failing]] of [
    ['p0 > 1m','p0 >= 0ms'],['p99.9 of Get order > 1m','p99.9 of Get order >= 0ms'],['p100 > 1m','p100 >= 0ms'],
    ['avg-rt > 1m','avg-rt >= 0ms'],['stdev-rt > 1m','stdev-rt >= 0ms'],['hits > 3','hits >= 3'],
    ['succ < 100%, continue','succ >= 100%, continue as failed'],['fail > 1%','fail >= 0%'],
    ['rc500 > 0','rc200 >= 3'],['rc5?? of Get order > 0','rc2?? of Get order > 2'],
    ['slow: p95 of Get order > 1m',{subject:'hits',label:'Get order',tier:'request',condition:'>=',threshold:3}],
    [{subject:'hits',tier:'transaction',condition:'>',threshold:3,fail:true},'hits of shop >= 3'],
  ].entries()){
    assert.equal(await run(passing,'pass'+index),0,JSON.stringify(passing));
    assert.equal(await run(failing,'fail'+index),3,JSON.stringify(failing));
  }
});

test('refused rules say what to do',()=>{
  const refused=(rule,message)=>assert.throws(()=>journeyCriteria([{module:'passfail',criteria:[rule]}]),message,JSON.stringify(rule));
  refused('concurr > 1',/journey rules use p0 to p100/);
  refused('p95 > 1s for soon',/invalid/);
  refused({subject:'hits',condition:'>',threshold:1,tier:'step'},/tier transaction or request/);
  for(const rule of ['fail > 1%','fail > 1%, continue',{subject:'fail',condition:'>',threshold:'1%'},
    {subject:'fail',condition:'>',threshold:'1%',fail:true},'bytes > 1kb','avg-lt > 1s','avg-ct > 1s','p95 > 1s for 10s, stop as failed',
    {subject:'p95',condition:'>',threshold:'1s',timeframe:10,stop:true},'fail > 1%, continue as non-failed'])
    assert.equal(journeyCriteria([{module:'passfail',criteria:[rule]}]).length,1);
});

test('every refused rule is reported at its own line, in text and mapping form',()=>{
  const text=`scenarios:
  shop:
    steps:
      - request: http://localhost/
        label: Home
reporting:
  - module: passfail
    criteria:
      - {subject: p95, label: Home, condition: '>', threshold: 1s, optional: true}
      - p95 of Home > 1s
      - {subject: p96x, condition: '>', threshold: 1s}
      - concurr > 1
`;
  assert.throws(()=>parseProject(text,'shop.yaml'),error=>{
    assert.deepEqual(error.problems.map(({line,code,message})=>[line,code,message.replace(/ See https\S+$/,'')]),[
      [9,'invalid_criterion','Journey criterion 1: optional works only in workload files. Remove it.'],
      [11,'invalid_criterion','Journey criterion 3: journey rules use p0 to p100, avg-rt, avg-lt, avg-ct, stdev-rt, bytes, hits, throughput, concurrency, succ, fail or rc.'],
      [12,'invalid_criterion','Journey criterion 4: journey rules use p0 to p100, avg-rt, avg-lt, avg-ct, stdev-rt, bytes, hits, throughput, concurrency, succ, fail or rc.'],
    ]);
    return true;
  });
});

test('labels pick a transaction, then a request, and rc reads requests only',()=>{
  const read=(steps,criteria)=>{
    const plans=parseProject(stringify({version:1,scenarios:{shop:{steps}},reporting:[{module:'passfail',criteria}]}),'shop.yaml');
    return {messages:plans.problems.map(problem=>problem.message.replace(/ See https\S+$/,'')),
      tiers:resolveCriteria(plans.criteria,plans.plans).rules.map(rule=>rule.tier??'transaction')};
  };
  const url='http://localhost/';
  const both=[{transaction:'Pay',steps:[{label:'Pay',request:url},{id:'ping',request:url}]}];
  assert.deepEqual(read(both,['hits of Pay > 1','hits of ping > 1',{subject:'hits',label:'Pay',tier:'request',condition:'>',threshold:1}]),
    {messages:[],tiers:['transaction','request','request']});
  // Every top-level step is a transaction, so the scenario has no sample of its own.
  assert.deepEqual(read(both,['hits of shop > 1']).messages,['No step or transaction is named "shop".']);
  assert.deepEqual(read([...both,{request:url}],['hits of shop > 1']).messages,[]);
  for(const rule of ['rc500 of Pay > 0',{subject:'rc500',tier:'transaction',condition:'>',threshold:0}]){
    const steps=[{transaction:'Pay',steps:[{request:url}]}];
    assert.deepEqual(read(steps,[rule]).messages,['rc500 works for requests only. Use the label of a request.']);
  }
  assert.deepEqual(read([{go:url}],['rc500 > 0']).messages,['rc500 needs a request step.']);
  // English steps get their names when compiled.
  assert.deepEqual(read([{label:'Buy',ai:'Buy the book'}],['hits of Buy > 0','hits of Buy.2 > 0','rc500 > 0']).messages,[]);
  // A label with a reference names every value it can take. A reference that nothing sets is refused at load.
  assert.deepEqual(read([{label:'Item ${iteration}',request:url}],['hits of Item 1 > 0','hits of Item ${iteration} > 0']).messages,[]);
  assert.deepEqual(read([{label:'Item ${n}',request:url}],['hits of Item 1 > 0']).messages,['The label reference ${n} is not set anywhere in this project.']);
});

test('the documented file runs, and a label inside request is named',()=>{
  const text=label=>`version: 1
baseURL: http://localhost:3000
scenarios:
  shop:
    steps:
      - request: /health
${label}
execution:
  - {scenario: shop, executor: http, concurrency: 10, duration: 30s}
reporting:
  - module: passfail
    criteria:
      - p95 of Get order > 500ms
      - fail > 1%
`;
  const good=`      - label: Get order
        request:
          url: /orders/7
          assertJsonpath: {$.state: confirmed}`;
  assert.deepEqual(parseProject(text(good),'shop.yaml').problems,[]);
  const bad=`      - request:
          url: /orders/7
          label: Get order`;
  const [problem]=parseProject(text(bad),'shop.yaml').problems;
  assert.match(problem.message,/No step or transaction is named "Get order"\. shop\.yaml:9 puts label "Get order" inside request\. Move it beside request\./);
});

test('only a new condition can gain a stricter threshold without changing old criteria',()=>{
  const schema=version=>catalog.find(e=>e.id==='journey-project'&&e.version===version).schema;
  const before=schema('1.23.0'),after=structuredClone(schema('1.24.0'));
  const check=()=>checkCompatibility(before,after,'1.23.0','1.24.0','Add !=');
  assert.deepEqual(check(),[]);
  const guards=after.properties.reporting.items.properties.criteria.items.allOf;
  const added=guards.at(-1);
  added.if.properties.condition.const='=';
  assert.ok(check().some(error=>error.includes('allOf changed')));
  added.if.properties.condition.const='!=';
  added.else=false;
  assert.ok(check().some(error=>error.includes('allOf changed')));
  delete added.else;
  guards.shift();
  assert.ok(check().some(error=>error.includes('allOf changed')));
});

test('throughput and concurrency read the same as text and as a mapping',()=>{
  const read=rule=>journeyCriteria([{module:'passfail',criteria:[rule]}]);
  const data=new ResultAggregator();
  for(const [second,users] of [[1,2],[2,5],[3,1]])for(let i=0;i<4;i++)data.add({timestampMs:second*1000,scenarioId:'x',executor:'journey',
    label:'shop',sampleKind:'transaction',elapsedMs:10,outcome:'passed',concurrency:users,partitionId:'p0'});
  for(const [subject,limit,actual] of [['throughput','5/s',4],['concurrency',50,5]])
    for(const logic of [undefined,'for','within','over']){
      const text=subject+' < '+limit+(logic?` ${logic} 2s`:'');
      const mapping={subject,condition:'<',threshold:limit,...(logic&&{logic,timeframe:'2s'})};
      for(const rule of [text,mapping]){
        const evaluator=new CriteriaEvaluator(read(rule));
        for(const second of [1000,2000,3000])evaluator.observeSecond(second,data);
        evaluator.finish(data);
        assert.equal(evaluator.state().triggered.length,1,JSON.stringify(rule));
        if(!logic)assert.equal(evaluator.reports()[0].actual,actual,JSON.stringify(rule));
      }
    }
  // The peak is of the whole run, also when the closed seconds have been folded into one total.
  const folded=new CriteriaEvaluator(read('concurrency >= 5'));
  for(const second of [1000,2000,3000]){folded.observeSecond(second,data);}
  data.compactBefore(4000);
  folded.finish(data);
  assert.equal(folded.reports()[0].actual,5);
});

test('a wrong unit names the right one',()=>{
  const refused=(rule,message)=>assert.throws(()=>journeyCriteria([{module:'passfail',criteria:[rule]}]),{message},JSON.stringify(rule));
  refused({subject:'throughput',condition:'<',threshold:'20ms'},'Journey criterion 1: throughput takes a number or a rate such as 20/s.');
  refused('throughput < 20%','Journey criterion 1: throughput takes a number or a rate such as 20/s.');
  for(const threshold of ['50s','50%','50/s'])
    refused({subject:'concurrency',condition:'<',threshold},'Journey criterion 1: concurrency takes a number of users such as 50.');
});

test('a real run with 5 users fails on throughput and reports the peak of the users',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.criteria-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>setTimeout(()=>res.end('ok'),200));
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(dir,'project.yaml');
  const run=async(rule,name)=>{
    await writeFile(file,stringify({version:1,execution:[{scenario:'shop',executor:'http',concurrency:5,duration:'3s'}],
      reporting:[{module:'passfail',criteria:[rule]}],
      scenarios:{shop:{steps:[{request:`http://127.0.0.1:${server.address().port}/`}]}}}));
    return promisify(execFile)(process.execPath,[join(process.cwd(),'dist/cli.js'),'run','--output',join(dir,name),file])
      .then(({stdout,stderr})=>({code:0,text:stdout+stderr}),e=>({code:e.code,text:e.stdout+e.stderr}));
  };
  const slow=await run('throughput < 1000/s','slow');
  assert.equal(slow.code,3,slow.text);
  assert.match(slow.text,/throughput ?< ?1000\/s/);
  const peak=await run('concurrency >= 5','peak');
  assert.equal(peak.code,3,peak.text);
  assert.equal((await run('concurrency > 5','over')).code,0);
});
