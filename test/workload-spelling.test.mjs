import {test} from 'node:test';
import assert from 'node:assert/strict';
import {compileConfig} from '../dist/config.js';
import {loadProject} from '../dist/journey/bundle.js';
import {validateLiveControlConfig,validateCohortControlConfig,validate} from '../dist/schemas/index.js';

const scenario={requests:['https://example.test/']};
const config=value=>compileConfig(['case.yaml'],{readSource:async()=>({path:'case.yaml',content:JSON.stringify(value)})});

test('load wrappers normalize only settings and leave names, headers and plugin data alone',async()=>{
  const data={holdFor:'x','hold-for':'y'};
  const source={execution:[{scenario:'holdFor',executor:'k6',holdFor:'4s',rampUp:'1s',liveControl:{maxVus:4},env:data}],
    scenarios:{holdFor:{...scenario,defaultAddress:'https://example.test',headers:data}},modules:{custom:data}};
  const {config:result}=await config(source);
  assert.deepEqual(result.execution[0],{scenario:'holdFor',executor:'k6','hold-for':'4s','ramp-up':'1s','live-control':{'max-vus':4},env:data});
  assert.deepEqual(result.scenarios.holdFor,{...scenario,'default-address':'https://example.test',headers:data});
  assert.deepEqual(result.modules.custom,data);
  await assert.rejects(config({execution:[{holdFor:'1s','hold-for':'1s'}]}),/hold-for.*holdFor/);
  await assert.rejects(config({execution:[{liveControl:{maxVus:5,'max-vus':5}}]}),/max-vus.*maxVus/);
});

test('live and cohort validators preserve limits through both spellings',()=>{
  const live={scenario,executor:'k6',concurrency:2,holdFor:'30s',liveControl:{maxVus:4}};
  const cohort={scenario,executor:'k6',iterations:3,cohortControl:{maxVus:2}};
  assert.deepEqual(validateLiveControlConfig(live,'linux'),[]);
  assert.deepEqual(validateCohortControlConfig(cohort),[]);
  assert.ok(validateLiveControlConfig({...live,concurrency:5},'linux').length);
  assert.ok(validateCohortControlConfig({...cohort,holdFor:'10s'}).length);
  for(const [id,value] of [['live-control-config',live],['cohort-control-config',cohort]]){
    assert.deepEqual(validate(id,'1.1.0',value),[]);
    assert.ok(validate(id,'1.0.0',value).length);
  }
  assert.ok(validate('live-control-config','1.1.0',{...live,'hold-for':'30s'}).length);
});

test('portable k6 admission accepts both styles without relaxing reviewed fields',()=>{
  const run=(execution,settings)=>loadProject(Buffer.from(JSON.stringify({
    execution:[{scenario:'books',executor:'k6',concurrency:2,iterations:3,...execution}],
    scenarios:{books:{requests:['/books'],...settings}},
  })),'load.yaml');
  const camel=run({loadSource:'yaml'},{defaultAddress:'https://example.test'});
  assert.deepEqual(camel,run({'load-source':'yaml'},{'default-address':'https://example.test'}));
  assert.throws(()=>run({loadSource:'yaml','load-source':'yaml'},{}),/load-source.*loadSource/);
  assert.throws(()=>run({loadSource:'yaml',liveControl:{}},{}),/Use named/);
});

test('includes and named overrides use native spelling without changing user names',async()=>{
  const files={
    'case.yaml':{includedConfigs:['settings.yaml'],cliAliases:{'fast-run':{execution:[{scenarioId:'cart',scenarioRef:'shop',holdFor:'2s'}]}}},
    'settings.yaml':{settings:{defaultExecutor:'jmeter'}},
  };
  const result=await compileConfig(['case.yaml'],{aliases:['fast-run'],readSource:async path=>({path,content:JSON.stringify(files[path])})});
  assert.deepEqual(result.config.execution,[{'scenario-id':'cart','scenario-ref':'shop','hold-for':'2s'}]);
  assert.equal(result.config.settings['default-executor'],'jmeter');
  assert.deepEqual(result.config['included-configs'],['settings.yaml']);
});
