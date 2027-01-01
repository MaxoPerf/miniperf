// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {resolveFlows} from '../dist/journey/flows.js';
import {checkFiles} from '../dist/journey/lock-for.js';
import {filesOfStep} from '../dist/steps/files.js';
import {compiledTwin,runtimeAction} from '../dist/journey/twin.js';

test('runtime prompts in scalar and explicit syntax keep the same default permission',()=>{
  for(const instruction of ['Click sign in','Tap checkout','Type name','Fill address','Read total','Select account']){
    for(const source of [instruction,{ai:instruction},{ai:{instruction}}]){
      const {steps}=resolveFlows([source],process.cwd(),{mode:'runtime'});
      assert.equal(steps[0].ai.action,'assert');
    }
  }
  assert.throws(()=>runtimeAction({instruction:'Type name',input:'private'},'step'),/Set action: type/);
  assert.throws(()=>runtimeAction({instruction:'Type name',action:'type'},'step'),/requires a string input/);
  assert.equal(runtimeAction({instruction:'Type name',action:'type',input:'private'},'step'),'type');
  assert.equal(runtimeAction({instruction:'Click sign in',action:'act'},'step'),'act');
});

test('a pinned workspace retains historical Click lines without granting new scalar syntax a click',()=>{
  const use='maxoperf://team@1/flows/checkout.yaml';
  const content=JSON.stringify({steps:[{ai:'Click Continue'},'Click Continue']});
  const result=resolveFlows([{use,mode:'runtime'}],process.cwd(),{read:key=>key===use?content:undefined});
  assert.deepEqual(result.steps.map(step=>step.ai.action),['act','assert']);
});

test('a call that compiles afresh ignores the pins of a shared flow, and a step that says so itself is refused',t=>{
  const root=mkdtempSync(join(tmpdir(),'miniperf-twin-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(join(root,'flows'));
  writeFileSync(join(root,'flows','Buy.yaml'),JSON.stringify({steps:[{ai:{instruction:'Buy it',action:'act',compiled:[{click:{css:'#buy'}}]}}]}));
  const fresh=resolveFlows([{use:'Buy',mode:'compile-on-run'}],root,{});
  assert.equal(fresh.steps[0].ai.compiled,undefined);
  assert.equal(fresh.steps[0].ai.instruction,'Buy it');
  // The other calls of the same flow keep them.
  assert.deepEqual(resolveFlows([{use:'Buy',mode:'compiled'}],root,{}).steps[0].ai.compiled,[{click:{css:'#buy'}}]);
  const own={instruction:'Buy it',compiled:[{click:{css:'#buy'}}]};
  assert.throws(()=>resolveFlows([{ai:{...own,mode:'compile-on-run'}}],root,{}),/remove ai\.compiled/);
  assert.throws(()=>resolveFlows([{mode:'compile-on-run',ai:own}],root,{}),/remove ai\.compiled/);
  // Broken pins are reported also when they are not used.
  writeFileSync(join(root,'flows','Buy.yaml'),JSON.stringify({steps:[{ai:{instruction:'Buy it',compiled:[{clik:'#buy'}]}}]}));
  assert.throws(()=>resolveFlows([{use:'Buy',mode:'compile-on-run'}],root,{}),/expected one supported browser action/);
});

test('pins beside an action take each form that a lock row holds',()=>{
  const twin=(action,...compiled)=>compiledTwin({instruction:'x',action,compiled},undefined,'compiled','step').map(item=>item.action);
  const twice={doubleClick:{css:'#a'}},click={click:{css:'#a'}};
  assert.deepEqual(twin('act',twice,click),[twice,click]);
  assert.deepEqual(twin('act',twice),[twice]);
  assert.throws(()=>twin('assert',click),/does not match the runtime action/);
  for(const go of ['javascript:alert(1)','file:///etc/passwd','https://u:p@a.test/'])for(const action of [undefined,'act'])
    assert.throws(()=>twin(action,{go}),/expected one supported browser action/,go);
  for(const go of ['/cart','${env.URL}/a','about:blank'])assert.deepEqual(twin('act',{go}),[{go}]);
  assert.throws(()=>twin('act',{go:{adress:'https://a.test/'}}),/expected one supported browser action/);
});

test('a project keeps the notes of its author in x- keys',()=>{
  const text=extra=>JSON.stringify({version:1,scenarios:{main:{steps:[{pauseFor:'1s'}]}},...extra});
  const problems=extra=>checkFiles({files:{'miniperf.yaml':text(extra)},entry:'miniperf.yaml'}).problems.map(problem=>problem.code);
  assert.deepEqual(problems({'x-owner':{team:'shop'}}),[]);
  assert.deepEqual(problems({owner:'shop'}),['unknown_key']);
});

test('saved actions do not let the AI act under mode: runtime, and the error names what does',()=>{
  const ai={instruction:'Check the agree box',compiled:[{click:{css:'#agree'}}]};
  const called=extra=>resolveFlows([{ai:{...ai,...extra}}],process.cwd(),{mode:'runtime'}).steps[0].ai.action;
  assert.throws(()=>called(),/does not match the runtime action.*action: act/);
  assert.equal(called({action:'act'}),'act');
});

test('saved actions give several files and answer a prompt',()=>{
  const twin=action=>compiledTwin({instruction:'x',compiled:[action]},undefined,'compiled','step').map(item=>item.action);
  for(const action of [{upload:{css:'#f',files:['a.png','b.png']}},{dialog:{mode:'accept',prompt:'abc'}}])assert.deepEqual(twin(action),[action]);
  for(const action of [{upload:{css:'#f',files:[]}},{upload:{css:'#f',file:'a.png',files:['b.png']}},{dialog:{mode:'dismiss',prompt:'abc'}}])
    assert.throws(()=>twin(action),/expected one supported browser action/);
  assert.deepEqual(filesOfStep({ai:{instruction:'Send the photos',compiled:[{upload:{css:'#f',files:['a.png','b.png']}},{click:{css:'#a'}}]}}),['a.png','b.png']);
});
