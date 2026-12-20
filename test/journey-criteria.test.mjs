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
import {journeyCriteria} from '../dist/journey/criteria.js';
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
    {subject:'hits',condition:'<',threshold:5},
    {subject:'hits',condition:'<',threshold:5,stop:true},
    {subject:'hits',condition:'<',threshold:5,stop:false,tier:'request'},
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

// feature: projectKeys/reporting
test('native run evaluates the final criterion verdict',async t=>{
  const dir=await mkdtemp(join(process.cwd(),'.criteria-test-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer((req,res)=>res.end('ok'));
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
  const cli=promisify(execFile);
  for(const [condition,output,problem] of [
    ['<','unavailable',/criterion 1.*absent.*has unavailable transaction evidence .*hits<5/],
    ['!=','failed',/criterion 1.*absent.*failed .*hits!=5/],
  ]){
    project.reporting=[{module:'passfail',criteria:[
      {subject:'hits',label:'absent',condition,threshold:5,stop:false},
    ]}];
    await writeFile(file,stringify(project));
    await assert.rejects(runJourney(file,{directory:join(dir,output),signal:t.signal}),
      e=>e.exitCode===3&&e.position.rule===1&&problem.test(e.message));
    const saved=JSON.parse(await readFile(join(dir,output,'miniperf-verdict.json'),'utf8'));
    assert.deepEqual(saved.verdict,{status:'failed',exit_code:3,reason:'criterion_failed',criterion:{rule:1}});
    await assert.rejects(cli(process.execPath,[join(process.cwd(),'dist/cli.js'),'run',file,
      '--frozen','--output',join(dir,'cli-'+output),'--json']),e=>{
      assert.equal(e.code,3);
      assert.match(JSON.parse(e.stdout).error,problem);
      return true;
    });
  }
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
