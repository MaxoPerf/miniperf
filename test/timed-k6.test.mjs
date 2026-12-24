// tier: unit
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {loadProject} from '../dist/journey/bundle.js';
import {inspectFrozenJourneyBundle,packJourney,previewJourneyBundle,previewLoadWorkers} from '@maxoperf/miniperf';

const timed={executor:'k6',scenario:'shop',concurrency:5,loadSource:'yaml',holdFor:'11s',rampUp:'3s'};
function plan(change={},shop={script:'cart.js'}){
  const source={execution:[{...timed,...change}],scenarios:{shop}};
  return loadProject(Buffer.from(JSON.stringify(source)),'load.yaml').plan;
}

test('timed native k6 publishes the inclusive duration on every shard alongside fixed plans',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'timed-k6-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'load.yaml'),archive=join(dir,'archive.json');
  await writeFile(file,`execution:
  - executor: k6
    scenario: shop
    load-source: yaml
    concurrency: 5
    hold-for: 11s
    ramp-up: 3s
    env: {TARGET: "https://shop.invalid"}
    files: [items.csv]
  - executor: jmeter
    scenario: fixed
    concurrency: 2
    iterations: 3
scenarios:
  shop: {script: cart.js}
  fixed: {requests: ["https://shop.invalid/health"]}
`);
  await writeFile(join(dir,'cart.js'),'throw Error("do not evaluate during inspection");');
  await writeFile(join(dir,'items.csv'),'item\nbook\n');
  const review=previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(a=>a.path),['cart.js','items.csv','load.yaml']);
  await packJourney(file,archive,review.revision);
  const inspection=await inspectFrozenJourneyBundle(archive,review.revision);
  assert.equal(inspection.plan.version,2);
  assert.equal(inspection.plan.users,7);
  assert.equal(inspection.plan.maxWorkers,2);
  assert.deepEqual(inspection.plan.executions[0],plan().executions[0]);
  const workers=previewLoadWorkers(inspection.plan,2);
  assert.deepEqual(workers.map(w=>w.executions),[3,2].map(users=>[
    {name:'shop',executor:'k6',users,totalIterations:null,durationMs:11000,rampMs:3000},
    {name:'fixed',executor:'jmeter',users:1,totalIterations:3},
  ]));
  assert.doesNotMatch(JSON.stringify(inspection),/shop\.invalid|do not evaluate/);
});

test('native k6 uses whole seconds and includes ramp time in the advertised duration',()=>{
  for(const [holdFor,rampUp,durationMs,rampMs] of [
    ['1s',undefined,1000,0],['1s','0s',1000,0],['11s','11s',11000,11000],
    ['864000s','86400s',864000000,86400000],
  ]){
    const row=plan({holdFor,rampUp}).executions[0];
    assert.deepEqual([row.durationMs,row.rampMs,row.iterations],[durationMs,rampMs,null]);
  }
});

test('timed wrappers reject ambiguous ownership, invalid seconds and other workloads',()=>{
  for(const change of [
    {loadSource:undefined},{loadSource:'script'},{iterations:1},{iterations:null},
    {holdFor:undefined},{holdFor:undefined,iterations:1},{holdFor:'0s'},{holdFor:'864001s'},
    {holdFor:'864000s',rampUp:'86401s'},{rampUp:'12s'},{concurrency:0},
    {'hold-for':'11s'},{'ramp-up':'3s'},{'load-source':'yaml'},
    ...['1ms','1m',1,null,' 1s','1s ','1.0s','-1s','01s','1S','+1s'].flatMap(value=>[{holdFor:value},{rampUp:value}]),
  ])assert.throws(()=>plan(change),Error,JSON.stringify(change));
  for(const executor of ['jmeter','gatling','locust','k6']){
    if(executor!=='gatling')assert.throws(()=>plan({executor},{requests:['https://shop.invalid']}));
    if(executor!=='k6')assert.throws(()=>plan({executor,loadSource:undefined}));
  }
});

test('timed wrapper inspection rejects YAML aliases, tags, ambiguous scalars and merge modifiers',()=>{
  const yaml=`execution:
  - {executor: k6, scenario: shop, concurrency: 2, loadSource: yaml, holdFor: 4s}
scenarios:
  shop: {script: cart.js}
`;
  for(const source of [
    yaml.replace('shop,','&id shop,').replace('  shop:', '  *id :'),
    yaml.replace('4s','!!str 4s'),
    yaml.replace('4s','4s, env: {TEST_MODE: on}'),
    yaml.replaceAll('shop','^shop'),
  ])assert.throws(()=>loadProject(Buffer.from(source),'load.yaml'));
});

test('generated iteration-only k6 scripts cannot acquire a timed schedule through a wrapper',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'generated-timed-k6-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'load.yaml');
  await writeFile(file,JSON.stringify({execution:[timed],scenarios:{shop:{script:'cart.js'}}}));
  for(const marker of ['// MiniPerf portable k6 v1\n','\ufeff  // MiniPerf portable k6 v2\r\n']){
    await writeFile(join(dir,'cart.js'),marker+'export default function(){}');
    assert.throws(()=>previewJourneyBundle(file),/iteration count/);
  }
});
