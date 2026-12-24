// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileSteps,compiledOperation} from '../dist/journey/compile.js';

test('compiled operations retain owner identity across twins, generation and lock replay',async t=>{
  const root=mkdtempSync(join(tmpdir(),'origin-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'project.yaml'); writeFileSync(file,'scenarios: {}');
  const steps=[{ai:{action:'act',instruction:'Click first',compiled:{click:{css:'#first'}}}},
    {ai:{instruction:'Choose product',mode:'compiled'}}];
  const options={file,scenario:'shop',signal:new AbortController().signal,
    provider:async()=>[{click:{css:'#product'}}]};
  for(const frozen of [false,true]){
    const rows=await compileSteps(steps,{...options,frozen});
    assert.deepEqual(compiledOperation(rows[0]),{path:'steps[0]',index:0,total:1});
    assert.deepEqual(compiledOperation(rows[1]),{path:'steps[1]',index:0,total:1});
    assert.equal(compiledOperation({...rows[1]}),undefined);
  }
  const preview=await compileSteps([steps[0]],{...options,preview:true});
  assert.equal(compiledOperation(preview[0]),undefined);
});
