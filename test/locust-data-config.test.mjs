// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {loadConfig} from '../dist/config.js';

const url='${BASE}/books?q=${csv.title}&lang=${LANG}&n=${csv.id}';
const resolved='https://shop.test/books?q=${csv.title}&lang=en&n=${csv.id}';
const regular='https://shop.test/books?q=override&lang=en&n=9';
const env={BASE:'https://shop.test',LANG:'en','csv.title':'override','csv.id':9};
const load=(document,overrides=[])=>loadConfig(['test.yaml'],{env:{},overrides,
  readSource:async path=>({path,content:JSON.stringify({settings:{env},...document})})});

for(const executor of ['locust','k6'])test('generated '+executor+' CSV URLs retain row values only in request positions',async()=>{
  const entry={url,label:'${csv.title}',headers:{url:'${csv.title}'},body:{url:'${csv.title}',dataOffset:5}};
  const expected={url:resolved,label:'override',headers:{url:'override'},body:{url:'override',dataOffset:5}};
  const scenario={dataSources:['${LANG}.csv'],dataOffset:1,requests:[url,entry,{transaction:'${csv.title}',do:[url,entry]}]};
  const config=await load({execution:[{executor,scenario:'shop'}],scenarios:{shop:scenario,unrelated:scenario}},
    ['scenarios.shop.data-offset=4']);
  assert.deepEqual(config.scenarios.shop,{'data-sources':['en.csv'],'data-offset':4,
    requests:[resolved,expected,{transaction:'override',do:[resolved,expected]}]});
  assert.equal(config.scenarios.unrelated.requests[0],regular);
});

test('CSV expansion follows inline Locust, the default executor, and class aliases',async()=>{
  const scenario={'data-sources':['books.csv'],'data-offset':1,requests:[url]};
  const config=await load({settings:{env,defaultExecutor:'load'},modules:{load:{class:'vendor.modules._locustio.LocustIOExecutor'}},
    execution:{scenario}},['execution.scenario.dataOffset=3']);
  assert.deepEqual(config.execution.scenario,{...scenario,'data-offset':3,requests:[resolved]});
  await assert.rejects(load({execution:{executor:'locust',scenario:{...scenario,dataOffset:1}}}),/not both/);
});

test('k6 YAML load-source shares protected CSV references with Locust and accepts a class alias',async()=>{
  const modules={load:{class:'vendor.modules.k6.K6Executor'}};
  const scenario={dataSources:['books.csv'],requests:[url]};
  const execution=[{executor:'load',loadSource:'yaml',scenario:'shop'},{executor:'locust',scenario:'shop'},
    {executor:'k6','load-source':'yaml',scenario}];
  const config=await load({execution,modules,scenarios:{shop:scenario}});
  assert.equal(config.scenarios.shop.requests[0],resolved);
  assert.equal(config.execution[2].scenario.requests[0],resolved);
  await assert.rejects(load({execution,modules,scenarios:{shop:scenario}},['execution.1.executor=jmeter']),/shared|conflict/i);
});

test('plain generated requests, scripts, and other executors keep ordinary environment substitutions',async()=>{
  const base={requests:[url],dataSources:['books.csv']};
  const config=await load({execution:[
    {executor:'locust',scenario:{requests:[url]}},
    {executor:'locust',scenario:{...base,script:'load.py'}},
    {executor:'k6',scenario:{requests:[url]}},
    {executor:'k6',scenario:{...base,script:'load.js'}},
    {executor:'jmeter',scenario:base},
  ]});
  for(const entry of config.execution)assert.equal(entry.scenario.requests[0],regular);
});

test('sharing a CSV scenario with another executor rejects only conflicting URL expansions',async()=>{
  const execution=['locust','jmeter'].map(executor=>({executor,scenario:'shop'}));
  const scenarios={shop:{requests:[url],dataSources:['books.csv']}};
  await assert.rejects(load({execution,scenarios}),/shared|conflict/i);
  const config=await load({execution,scenarios,settings:{env:{BASE:env.BASE,LANG:env.LANG}}});
  assert.equal(config.scenarios.shop.requests[0],resolved);
});

test('URL expansion respects final executor aliases and overrides while leaving CSV rows for Locust',async()=>{
  const settings={env:{...env,TARGET:'shop',RUNNER:'load',lookup:'${BASE}'}};
  const modules={load:{class:'vendor.modules._locustio.LocustIOExecutor'}};
  const execution=[{scenario:'${TARGET}',executor:'${RUNNER}'}];
  const scenarios={shop:{dataSources:['books.csv'],requests:[url.replace('BASE','lookup')]}};
  const config=await load({settings,modules,execution,scenarios});
  assert.equal(config.scenarios.shop.requests[0],resolved);
  const other=await load({settings,modules,execution,scenarios},['execution.0.executor=jmeter']);
  assert.equal(other.scenarios.shop.requests[0],regular);
});

test('CSV rows keep quoted delimiters and carriage returns and reject partial quotes',async()=>{
  const {queryRows}=await import('../dist/executors/load/query-csv.js');
  const columns=new Set(['title','lang']);
  const csv='\uFEFFlang,title\r\n\r\nen,"a,b\r"\r\nes,"line\n""two"""\n';
  assert.deepEqual(queryRows(csv,columns),[['a,b\r','en'],['line\n"two"','es']]);
  for(const text of ['lang,title\nen,"one"two','lang,title\nen,abc"def','lang,"title\r"\nen,book',
    'lang,title\nen,x\0', 'lang,title\nen,ok\n'+ 'en,x\n'.repeat(100000)])
    assert.throws(()=>queryRows(text,columns),/Locust CSV/);
});

// feature: executionKeys/scenario
test('lint accepts a normalized generated Locust scenario with a local CSV offset',async()=>{
  const {lintConfig}=await import('../dist/lint.js');
  const config=await load({execution:[{executor:'locust',scenario:'shop'}],
    scenarios:{shop:{dataSources:['books.csv'],dataOffset:1,requests:[url]}}});
  assert.deepEqual(lintConfig(config).problems,[]);
});
