import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {runJourney,compileJourney} from '@maxoperf/miniperf';
import {inspectFrozenPlan} from '../dist/journey/api.js';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'control-admission-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'shop'}],scenarios:{shop:{
    steps:[{id:'gate',if:{ai:'Ready?'},then:[{click:'#buy'}]}]}}}));
  return {file,directory:join(root,'out')};
}

test('legacy evaluators cannot authorize a control before launch',async t=>{
  const {file,directory}=await fixture(t);
  await assert.rejects(runJourney(file,{directory,signal:t.signal,runtimeProvider:{decide(){throw Error('must never be called');}}}),/decideControl/);
});
test('frozen control inspection preserves typed broker metadata without inference',async t=>{
  const {file}=await fixture(t);
  await compileJourney(file,{signal:t.signal});
  const nodes=[];
  const result=await inspectFrozenPlan(file,t.signal,nodes);
  assert.equal(result.executions[0].runtime,true);
  assert.equal(nodes.length,1);
  assert.equal(nodes[0].mode,'decide');
  assert.equal(nodes[0].control.id,'gate');
  assert.equal(nodes[0].control.path,'steps[0]');
  assert.equal(nodes[0].control.question,'Ready?');
});
