// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileSteps} from '../dist/journey/compile.js';

test('required read-only lookup runs once on fresh compilation and is reused on replay',async t=>{
  const root=mkdtempSync(join(tmpdir(),'lookup-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'project.yaml'); writeFileSync(file,'scenarios: {}');
  const calls=[];
  const step={ai:{instruction:'Click CSS #buy',mode:'compiled',tools:[{call:'shop.find',with:{sku:'a'}}]}};
  const options={file,scenario:'cart',signal:new AbortController().signal,trustTools:true,
    projectTools:{shop:{module:'shop.mjs',functions:{find:{ai:true,readOnly:true,parameters:['sku']}}}},
    toolAccess:names=>({names,call:async(name,args)=>{calls.push([name,args]);return {selector:'#buy'};}}),
    provider:async(_prompt,_access,_page,_sequence,_api,results)=>{
      assert.deepEqual(results,[{call:'shop.find',result:{selector:'#buy'}}]);
      return [{click:{css:results[0].result.selector}}];
    }};
  const result=await compileSteps([step],options);
  assert.deepEqual(calls,[['shop.find',{sku:'a'}]]);
  assert.deepEqual(await compileSteps([step],{...options,frozen:true}),result);
  assert.equal(calls.length,1);
  await assert.rejects(compileSteps([{ai:{...step.ai,mode:'compile-on-run'}}],{...options,trustTools:false}),/trust-tools/);
  assert.equal(calls.length,1);
});

test('project tool is called on each compile-on-run and stale input stops inference',async t=>{
  const {createTools}=await import('../dist/journey/tools.js');
  const root=mkdtempSync(join(tmpdir(),'lookup-project-')); t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'project.yaml'); writeFileSync(file,'scenarios: {}');
  writeFileSync(join(root,'shop.mjs'),`export function find({sku}) { return {selector:'#'+sku}; }`);
  const project={tools:{shop:{module:'shop.mjs',functions:{find:{ai:true,readOnly:true,parameters:['sku']}}}}};
  const signal=new AbortController().signal,tools=createTools(project,root,signal); t.after(()=>tools.close());
  const step={ai:{instruction:'Choose product',mode:'compile-on-run',tools:[{call:'shop.find',with:{sku:'item'}}]}};
  let calls=0;
  const options={file,scenario:'cart',signal,trustTools:true,projectTools:project.tools,
    toolAccess:names=>{const access=tools.aiAccess(names,{phase:'compile'});return {...access,call:async(...args)=>{calls++;return access.call(...args);}};},
    provider:async(_a,_b,_c,_d,_e,results)=>[{click:{css:results[0].result.selector}}]};
  await compileSteps([step],options); await compileSteps([step],options);
  assert.equal(calls,2);
  const unsafe=structuredClone(project.tools); delete unsafe.shop.functions.find.readOnly;
  await assert.rejects(compileSteps([step],{...options,projectTools:unsafe}),/read-only/);
  assert.equal(calls,2);
  let inferred=false;
  await assert.rejects(compileSteps([step],{...options,toolAccess:names=>({names,call:async()=>{
    writeFileSync(file,'changed');return {selector:'#item'};
  }}),provider:async()=>{inferred=true;return [];}}),/changed/);
  assert.equal(inferred,false);
});
