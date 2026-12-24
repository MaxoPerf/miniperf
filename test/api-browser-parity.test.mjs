// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {apiNativePlan} from '../dist/journey/api-native-plan.js';
import {browserControlSteps} from '../dist/executors/functional/playwright-control-export.js';
import {controlFields} from '../dist/journey/control.js';
import {nativeHookFields} from '../dist/journey/native-hooks.js';
import {condition} from '../dist/journey/conditions.js';

// Every key the native API plan accepts needs a recorded browser-parity decision.
const accepted=source=>{
  const found={};
  // Dataset keys are file handling, not a step capability.
  for(const [,object,list] of source.matchAll(/only\((\w+),\[([^\]]*)\]/g)){
    if(object==='spec'&&list.startsWith("'rows'"))continue;
    for(const [,key] of list.matchAll(/'([^']+)'/g))(found[object]??=new Set()).add(key);
  }
  return Object.fromEntries(Object.entries(found).map(([object,keys])=>[object,[...keys].sort()]));
};
// These parsers validate AI control nodes and hooks before native lowering.
function scopedKeys(prefix,fields) {
  return Object.fromEntries(Object.entries(fields)
    .map(([scope,keys])=>[prefix+'.'+scope,[...keys].sort()]));
}
function inventory(planSource,controls=controlFields,hooks=nativeHookFields) {
  return {...accepted(planSource),...scopedKeys('control',controls),...scopedKeys('hook',hooks)};
}
const {comment:_,...decisions}=JSON.parse(readFileSync('docs/api-browser-parity.json','utf8'));
const source=readFileSync('src/journey/api-native-plan.ts','utf8');
const decided=()=>Object.fromEntries(Object.entries(decisions).map(([object,keys])=>[object,Object.keys(keys).sort()]));

test('every accepted native API key has a browser-parity decision, and no decision is stale',()=>{
  assert.deepEqual(decided(),inventory(source));
  for(const keys of Object.values(decisions))
    for(const [key,decision] of Object.entries(keys))assert.match(decision,/^(shared|different|api-only)$/,key);
});

test('a new capability without a decision fails the gate',()=>{
  for(const list of ["'retry','upload','cleanup'","'actual','equals'","'method','url','headers'"]){
    const added=source.replace(list,list+",'auth'");
    assert.notEqual(added,source);
    assert.notDeepEqual(inventory(added),decided());
  }
});

test('every new control field or native hook option needs a browser decision',()=>{
  for(const scope of Object.keys(controlFields)){
    const changed={...controlFields,[scope]:[...controlFields[scope],'newOption']};
    assert.notDeepEqual(inventory(source,changed),decided());
  }
  for(const scope of Object.keys(nativeHookFields)){
    const changed={...nativeHookFields,[scope]:[...nativeHookFields[scope],'newEvent']};
    assert.notDeepEqual(inventory(source,controlFields,changed),decided());
  }
});

const origin='https://shop.example';
const native=steps=>apiNativePlan(JSON.stringify({version:1,execution:[{executor:'http',scenario:'shop'}],
  headers:{Accept:'application/json'},scenarios:{shop:{steps}}})).control;

test('HTTP and browser plans compare the same saved label with either condition form',()=>{
  const decide={decide:{ai:'State?',choices:['ready','pending']},save:'state'};
  for(const predicate of [{actual:'${state}',equals:'ready'},{expression:'${state} == "ready"'}]){
    for(const key of Object.keys(predicate))assert.equal(decisions.spec[key],'shared',key);
    const steps=[decide,{if:predicate,then:[]}];
    const api=native([{request:{url:origin,status:200}},...steps]).at(-1);
    const browser=browserControlSteps(steps,origin,'values').at(-1);
    const full=browserControlSteps(steps,origin,'full').at(-1);
    for(const plan of [api,browser])assert.deepEqual([plan.kind,plan.variable,plan.equals],['ifValue','state','ready']);
    for(const state of decide.decide.choices)assert.equal(condition(full.condition)({state}),state===api.equals);
  }
});

test('only HTTP waits issue refresh requests and their headers come from defaults',()=>{
  const waitFor={ai:'Ready?',timeout:'2s',maxAttempts:2};
  const refresh={method:'HEAD',url:origin+'/status'};
  const steps=[{waitFor:{...waitFor,refresh}}];
  const [http]=native(steps);
  assert.deepEqual(http.refresh,{...refresh,headers:{accept:'application/json'}});
  for(const key of Object.keys(http.refresh))assert.equal(decisions.refresh[key],'api-only',key);
  assert.throws(()=>native([{waitFor:{...waitFor,refresh:http.refresh}}]),/bodyless GET or HEAD refresh/);
  assert.throws(()=>browserControlSteps(steps,origin,'full'),/refresh requires an HTTP executor/);
  assert.equal(browserControlSteps([{waitFor}],origin,'full')[0].node.evidence,'page');
});
