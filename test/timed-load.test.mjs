// tier: e2e
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import test from 'node:test';
import {promisify} from 'node:util';
import {inspectFrozenJourneyBundle,previewJourneyBundle,previewLoadWorkers} from '@maxoperf/miniperf';
import {loadProject} from '../dist/journey/bundle.js';

const url='https://shop.invalid/catalog';
for(const executor of ['locust','gatling']){
  const gatling=executor==='gatling';
  function plan(change={},scenario={requests:[url]}){
    const row={executor,scenario:'shop',concurrency:5,holdFor:'2s',...(gatling&&{loadSource:'yaml'}),...change};
    return loadProject(Buffer.from(JSON.stringify({execution:[row],scenarios:{shop:scenario}})),'load.yaml').plan;
  }

  test(executor+' adds ramp to hold without an iteration budget',()=>{
    for(const [holdFor,rampUp,durationMs,rampMs] of [
      ['1s',undefined,1000,0],['2s','5s',7000,5000],['864000s','0s',864000000,0],
      ['777600s','86400s',864000000,86400000],
    ]){
      const row=plan({holdFor,rampUp}).executions[0];
      assert.deepEqual([row.durationMs,row.rampMs,row.iterations],[durationMs,rampMs,null]);
    }
  });

  test(executor+' rejects mixed schedules and unsupported sources on timed HTTP plans',()=>{
    for(const change of [
      {iterations:1},{iterations:null},{holdFor:undefined,rampUp:'2s'},{holdFor:'0s'},
      {holdFor:'864000s',rampUp:'1s'},{rampUp:'86401s'},{rampUp:'03s'},{holdFor:1},
      {'hold-for':'2s'},{concurrency:0},{env:{}},{files:['books.csv']},
      {loadSource:gatling?undefined:'yaml'},{loadSource:'script'},{loadSource:null},
    ])assert.throws(()=>plan(change),Error,JSON.stringify(change));
    for(const scenario of [
      {script:gatling?'Shop.java':'shop.py'}, {steps:[{id:'one',request:{url,status:200}}]},
      {requests:[]}, {requests:[url],dataSources:['books.csv']},
      {requests:[url+'?q=prefix${csv.item}'],dataSources:['books.csv']},
      {requests:[url+'?q=${csv.item}'],dataSources:['books.csv'],dataOffset:0},
    ])assert.throws(()=>plan({},scenario),Error,JSON.stringify(scenario));
  });
}

test('Locust and Gatling share a reviewed CSV and keep complete schedules on uneven workers',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'timed-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const cli=async(...args)=>JSON.parse((await promisify(execFile)(process.execPath,[
    resolve('dist/cli.js'),'project',...args,'--json',
  ],{cwd:dir,signal:t.signal,timeout:15000})).stdout);
  const file=join(dir,'load.yaml'),data=join(dir,'books.csv');
  await writeFile(file,`execution:
  - {executor: locust, scenario: find, concurrency: 5, hold-for: 3s, ramp-up: 2s}
  - {executor: gatling, scenario: browse, concurrency: 3, load-source: yaml, holdFor: 4s}
scenarios:
  find:
    dataSources: [books.csv]
    requests: ['https://shop.invalid/catalog?q=\${csv.item}']
  browse:
    data-sources: [books.csv]
    defaultAddress: https://shop.invalid
    requests: ['/browse?code=\${csv.code}']
`);
  for(const column of ['item','code']){
    await writeFile(data,column+'\nprivate-title\n');
    assert.throws(()=>previewJourneyBundle(file),/CSV/);
  }
  await writeFile(data,'item,code\nprivate-title,123\n');
  const review=previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(a=>a.path),['books.csv','load.yaml']);
  const pin=['--revision',review.revision];
  assert.deepEqual(await cli('pack','load.yaml',...pin,'--output','bundle.json'),review);
  await rm(data);
  const inspected=await inspectFrozenJourneyBundle(join(dir,'bundle.json'),review.revision);
  const {plan}=inspected;
  assert.equal(plan.locustCsv,true);
  assert.equal(plan.gatlingCsv,true);
  assert.equal(plan.maxWorkers,3);
  const workers=previewLoadWorkers(plan,2);
  assert.deepEqual(workers.map(w=>w.executions),[0,1].map(index=>[
    {name:'find',executor:'locust',users:3-index,totalIterations:null,durationMs:5000,rampMs:2000},
    {name:'browse',executor:'gatling',users:2-index,totalIterations:null,durationMs:4000,rampMs:0},
  ]));
  const result=await cli('inspect','bundle.json',...pin,'--frozen','--workers','2');
  assert.deepEqual(result,{...inspected,workers});
  assert.doesNotMatch(JSON.stringify(result),/shop\.invalid|private-title/);
});
