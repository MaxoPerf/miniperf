// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileConfig} from '../dist/config.js';
import {defaults} from '../dist/defaults.js';
import {lintConfig} from '../dist/lint.js';
import {compilePlan} from '../dist/plan.js';

const url='${BASE}/books?title=${csv.title}';
const env={BASE:'https://shop.test','csv.title':'fallback',LOAD:'yaml'};
const scenario={dataSources:['books.csv'],requests:[url,{url,label:'${csv.title}'}]};
const row={executor:'gatling',scenario:'shop',loadSource:'yaml',concurrency:2,iterations:3};

async function load(execution,options={}) {
  const document={settings:{env},execution,scenarios:{shop:scenario}};
  const compiled=await compileConfig(['load.yaml'],{...options,
    readSource:async path=>({path,content:JSON.stringify(document)})});
  return compiled.applyEnvironment({},'artifacts');
}

for(const [mode,layer] of [['normal',defaults],['-n',{}]]) {
  test('Gatling CSV '+mode+' keeps the assigned worker offset and row references in the plan',async()=>{
    const config=await load([row],{defaults:layer,overrides:['scenarios.shop.dataOffset=9']});
    assert.deepEqual(lintConfig(config).problems,[]);
    const [target]=compilePlan(config).executions;
    assert.equal(target.executor,'gatling');
    assert.equal(target.settings['load-source'],'yaml');
    assert.equal(target.settings.concurrency,2);
    assert.equal(target.settings.iterations,3);
    const resolved='https://shop.test/books?title=${csv.title}';
    assert.deepEqual(target.scenario,{'data-sources':['books.csv'],'data-offset':9,
      requests:[resolved,{url:resolved,label:'fallback'}]});
  });
}

test('Gatling inline YAML reserves CSV expressions only on generated URLs with a source',async()=>{
  const config=await load([
    {...row,loadSource:'${LOAD}',scenario:{...scenario,dataOffset:3}},
    {...row,scenario:{requests:[url]}},
    {executor:'gatling',scenario},
  ]);
  assert.equal(config.execution[0].scenario.requests[0],'https://shop.test/books?title=${csv.title}');
  assert.equal(config.execution[0].scenario['data-offset'],3);
  for(const entry of config.execution.slice(1))
    assert.equal(entry.scenario.requests[0],'https://shop.test/books?title=fallback');
});

test('sharing generated Gatling requests with k6 preserves rows and rejects conflicting feeder expansion',async()=>{
  const config=await load([row,{...row,executor:'k6'}]);
  assert.equal(config.scenarios.shop.requests[0],'https://shop.test/books?title=${csv.title}');
  await assert.rejects(load([row,{executor:'gatling',scenario:'shop'}]),/Conflicting CSV/);
});
