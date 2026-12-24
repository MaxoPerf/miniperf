// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveFlows} from '../dist/journey/flows.js';

test('scalar actions and questions normalize without altering authored text',()=>{
  const question="Is the order confirmed?";
  const text='Click the sign in button';
  const short=resolveFlows([text,{if:question,then:[]}],process.cwd());
  const explicit=resolveFlows([{ai:text},{if:{ai:question},then:[]}],process.cwd());
  assert.deepEqual(short.steps,explicit.steps);
  assert.equal(short.resolution[0].mode,'auto');
});

test('expressions and malformed operators are not rewritten as questions',()=>{
  for(const value of ['ready','ready == true','ready = true?','${order.status} ==']){
    const result=resolveFlows([{if:value,then:[]}],process.cwd());
    assert.equal(result.steps[0].if,value);
  }
});

test('project parsing produces equivalent control plans for scalar and explicit questions',async t=>{
  const {mkdtemp,writeFile,rm}=await import('node:fs/promises');
  const {join}=await import('node:path');
  const {tmpdir}=await import('node:os');
  const {readProject}=await import('../dist/journey/project.js');
  const root=await mkdtemp(join(tmpdir(),'mode-source-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  const make=question=>`execution: [{scenario: main, executor: http}]\nscenarios:\n  main:\n    steps:\n      - request: {url: 'https://example.com/status'}\n      - if: ${question}\n        then: []\n`;
  await writeFile(file,make('"Is the order confirmed?"'));
  const short=readProject(file).plans[0];
  await writeFile(file,make('{ai: "Is the order confirmed?"}'));
  const explicit=readProject(file).plans[0];
  assert.deepEqual(short.steps,explicit.steps);
});

test('control questions inherit mode and guidance, including an explicit auto override',()=>{
  const result=resolveFlows([{if:{ai:'Is it ready?',mode:'auto',directives:['Use the status.']},then:[]}],process.cwd(),
    {workspace:{mode:'runtime',directives:['Use JSON.']}});
  assert.deepEqual(result.steps[0].if,{ai:'Is it ready?',mode:'auto',modeSource:'ai',directives:['Use JSON.','Use the status.']});
});

test('control provenance cannot be supplied by an author',()=>{
  for(const row of [
    {if:{ai:'Is it ready?',modeSource:'workspace'},then:[]},
    {if:{ai:'Is it ready?'},modeSource:'workspace',then:[]},
  ]) assert.throws(()=>resolveFlows([row],process.cwd()),/modeSource is generated/);
});

test('expanded controls carry resolved mode and ordered guidance into the plan',async()=>{
  const {controlNode}=await import('../dist/journey/control.js');
  const result=resolveFlows([{if:{ai:'Is it ready?',mode:'auto',directives:['Use the status.']},then:[]}],process.cwd(),
    {workspace:{mode:'runtime',directives:['Use JSON.']}});
  const node=controlNode(result.steps[0],'steps[0]');
  assert.equal(node.mode,'auto');
  assert.equal(node.modeSource,'ai');
  assert.deepEqual(node.guidance,['Use JSON.','Use the status.']);
});

test('native flow boundaries preserve legacy compile and four canonical choices',()=>{
  for(const [input,expected] of [['compile','compile'],['compiled','compiled'],['compile-on-run','compile-on-run'],['auto','auto'],['runtime','runtime']]){
    const result=resolveFlows([{ai:{instruction:'Verify the status',action:'assert'}}],process.cwd(),{nativeApi:true,scenario:{mode:input}});
    assert.equal(result.resolution[0].mode,expected);
  }
});

test('step-only mode is applied to its AI instruction',()=>{
  const result=resolveFlows([{ai:'Verify the status',mode:'compiled'}],process.cwd());
  assert.equal(result.resolution[0].mode,'compiled');
  assert.equal(result.steps[0].ai.mode,'compiled');
});
