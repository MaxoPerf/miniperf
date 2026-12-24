// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {validate,inferVersion,minimumVersion,catalog} from '../dist/schemas/index.js';
import {z} from 'zod';
import {journeyOutputs,mixedResult} from '../dist/schemas/journey-output.js';

const plain={version:1,name:'p',scenarios:{main:{steps:[{request:{url:'http://127.0.0.1:1/'}}]}}};
const mixed=extra=>({...plain,scenarios:{main:{...plain.scenarios.main,
  load:{protocolVus:1000,browserVus:20,duration:'10m',regions:['us-east']},
  runtimeAi:{sampling:{strategy:'cohort',users:5,iterationsEvery:10},
    budget:{max_decisions:200,max_cost_usd:5,stop_on_exhaust:'hard'},compile_majority:true},...extra}}});

test('mixed load and runtime AI scenario fields validate at 1.27.0', () => {
  assert.deepEqual(validate('journey-project','1.27.0',mixed()),[]);
  assert.equal(minimumVersion('journey-project',mixed()),'1.27.0');
  assert.equal(inferVersion('journey-project',mixed()),'1.27.0');
});
test('plain scenarios still validate and keep their older minimum version', () => {
  assert.deepEqual(validate('journey-project','1.27.0',plain),[]);
  assert.notEqual(minimumVersion('journey-project',plain),'1.27.0');
});
test('older schema versions reject the new fields', () => {
  assert.notDeepEqual(validate('journey-project','1.24.0',mixed()),[]);
});
test('stop_on_exhaust other than hard is rejected', () => {
  const bad=mixed();
  bad.scenarios.main.runtimeAi.budget.stop_on_exhaust='soft';
  assert.notDeepEqual(validate('journey-project','1.27.0',bad),[]);
});
test('output declaration exposes mixedVus, aiDecisions and budget; published 1.0.0 outputs stay unchanged', () => {
  const shape=z.object(mixedResult);
  const extra={mixedVus:{protocol:1000,browser:20},
    aiDecisions:{count:3,sampled:2,sampledOut:1,latency:12,cost:0.1,outcomes:{ok:2}},
    budget:{limit:null,spent:0,exhausted:false}};
  assert.ok(shape.safeParse(extra).success);
  assert.ok(shape.safeParse({}).success);
  assert.ok(!shape.safeParse({mixedVus:{protocol:'x',browser:1}}).success);
  const summary=journeyOutputs['journey-native-summary'][1].shape;
  for(const k of ['schemaVersion','executor','scenario','users','iterations','requests','runtimeCalls','files'])assert.ok(k in summary,k);
});
