// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {condition} from '../dist/journey/conditions.js';
import {assign} from '../dist/journey/variables.js';
import {browserControlSteps,playwrightControlExport} from '../dist/executors/functional/playwright-control-export.js';
import {seleniumControlExport} from '../dist/executors/functional/selenium-control-export.js';
import {k6BrowserControlExport} from '../dist/executors/load/k6-browser-control-export.js';

const options={origin:'https://shop.example',runtimeModule:'./runtime.js',playwrightModule:'playwright-core'};
const ready={decide:{ai:'Ready?'},save:'ready'};
const choice={decide:{ai:'State?',choices:['ship','hold']},save:'choice'};
const credential='ghp_'+'a'.repeat(32);
const dormant=step=>({if:{ai:'Active?'},then:[],else:[step]});
const guard=value=>({if:value,then:[]});
const bounded=steps=>({repeat:2,until:{ai:'Done?'},timeout:'1s',steps});

for(const emit of [playwrightControlExport,seleniumControlExport,k6BrowserControlExport]){
  test(emit.name+' rejects private questions and transient decisions before generation',()=>{
    assert.throws(()=>emit([dormant({decide:{ai:'Inspect '+credential},save:'ready'})],options),/public|credentials/);
    assert.throws(()=>emit([{...ready,save:'step.ready'},guard('${step.ready}'),guard('${step.ready}')],options),/destination/);
    assert.doesNotThrow(()=>emit([ready,guard('${ready}'),guard('${ready}')],options));
  });
}
for(const emit of [playwrightControlExport,seleniumControlExport]){
  test(emit.name+' checks scope in nested or dormant predicates',()=>{
    for(const value of ['loop.first',{expression:'loop.first'},{actual:'${loop.number}',equals:1}]){
      assert.throws(()=>emit([ready,dormant(guard(value))],options),/loop|variable|earlier/);
      assert.throws(()=>emit([bounded([]),guard(value)],options),/loop|variable|earlier/);
    }
    assert.throws(()=>emit([bounded([guard('loop.parent.first')])],options),/loop|variable|earlier/);
    assert.doesNotThrow(()=>emit([{repeat:2,steps:[bounded([guard('loop.first && loop.parent.first')])]}],options));
  });
  test(emit.name+' checks expression types even in short-circuited operands',()=>{
    for(const value of ['choice',{expression:'${choice}'},{expression:'true || !choice'},'false && (choice || true)',
      {actual:'${choice}',gt:0}]){
      assert.throws(()=>emit([choice,dormant(guard(value))],options),/boolean|comparison/);
    }
    assert.doesNotThrow(()=>emit([choice,dormant(guard({expression:'choice == "ship"'}))],options));
  });
  test(emit.name+' checks decoded literals and permits saved references in comparisons',()=>{
    for(const value of [{actual:'${choice}',equals:credential},
      {actual:[{value:credential}],contains:'${choice}'},
      'choice == "'+credential+'"','choice == "'+credential.replace('_','\\u005f')+'"']){
      assert.throws(()=>emit([choice,dormant({assert:value})],options),/public|credentials|Unsafe AI tool data/);
    }
    assert.doesNotThrow(()=>emit([choice,{assert:{actual:'state=${choice}',equals:'state=ship'}}],options));
    assert.doesNotThrow(()=>emit([choice,{assert:'choice != "${choice}"'}],options));
  });
}

test('two exported reads reuse the typed decision after the next step starts',()=>{
  const [decision,first,second]=browserControlSteps([
    {...ready,save:'iteration.ready'},guard('${iteration.ready}'),{assert:{expression:'iteration.ready'}},
  ],options.origin,'full');
  for(const answer of [true,false]){
    const scope={iteration:{id:1}};
    assign(scope,decision.node.destination,answer);
    for(const row of [first,second]){
      scope.step={};
      assert.equal(condition(row.condition)(scope),answer);
    }
  }
});
