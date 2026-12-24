// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney,inspectFrozenJourneyBundle,packJourney,previewJourneyBundle} from '@maxoperf/miniperf';
import {inspectForRuntimeBroker} from '../dist/journey/exchange.js';

const env={SITE:'https://runtime-only.example',FIELD:'worker-only-text'};

async function review(t,{instruction='Check the cart total',guidance='Use the order summary',action='assert',input}={}){
  const root=await mkdtemp(join(tmpdir(),'mp-env-runtime-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const signal=AbortSignal.timeout(10000);
  const file=join(root,'shop.yaml'),archive=join(root,'bundle.json');
  await writeFile(join(root,'rules.txt'),guidance);
  await writeFile(file,stringify({
    version:1,instructions:['./rules.txt'],
    execution:[{scenario:'cart',executor:'browser'}],
    scenarios:{cart:{steps:[
      {go:'${env.SITE}/cart'},
      {ai:{mode:'runtime',action,instruction,input}}
    ]}}
  }));
  await compileJourney(file,{signal,env});
  const {revision}=previewJourneyBundle(file);
  await packJourney(file,archive,revision);
  const inspection=await inspectFrozenJourneyBundle(archive,revision,signal);
  const raw=await readFile(archive,'utf8');
  const {files}=JSON.parse(raw);
  for(const value of Object.values(env)){
    assert.ok(!raw.includes(value));
    for(const encoded of Object.values(files))assert.ok(!Buffer.from(encoded,'base64').includes(value));
    assert.ok(!JSON.stringify(inspection).includes(value));
  }
  return {inspection,broker:()=>inspectForRuntimeBroker(archive,revision,signal)};
}

test('frozen browser navigation keeps a public target out of reviewed runtime AI instructions',async t=>{
  const {inspection,broker}=await review(t);
  const [execution]=inspection.plan.executions;
  assert.equal(execution.browser,true);
  assert.equal(execution.runtime,true);
  assert.deepEqual(inspection.bindings,{env:['SITE'],secret:[]});
  assert.doesNotMatch(JSON.stringify(inspection),/cart total|order summary/);
  const result=await broker();
  assert.deepEqual(result,{...inspection,runtimeNodes:[{
    id:execution.runtimeSteps[0].stepId,mode:'assert',refs:[],instruction:'Use the order summary\nCheck the cart total'
  }]});
});

test('broker inspection refuses dynamic instructions or inherited guidance without disclosing them',async t=>{
  for(const options of [
    {instruction:'Private check ${env.SITE}'},
    {instruction:'Private check $$${env.SITE}'},
    {guidance:'Private check ${secret.PRIVATE}'},
    {instruction:'$${literal} Private check ${user.name}'},
  ]){
    const {broker}=await review(t,options);
    await assert.rejects(broker,error=>{
      assert.match(error.message,/static instruction/i);
      assert.doesNotMatch(error.message,/private|SITE|user\.name|runtime-only/i);
      return true;
    });
  }
});

test('escaped literal instructions and worker-only type inputs remain separate',async t=>{
  const instruction='Type in the field marked $${env.LITERAL}';
  const {inspection,broker}=await review(t,{instruction,action:'type',input:'${env.FIELD}'});
  assert.deepEqual(inspection.bindings,{env:['FIELD','SITE'],secret:[]});
  const result=await broker();
  assert.deepEqual(result.runtimeNodes,[{
    id:inspection.plan.executions[0].runtimeSteps[0].stepId,mode:'type',refs:[],
    instruction:'Use the order summary\n'+instruction,input:'worker'
  }]);
});

test('broker inspection budgets inherited instructions together with each step',async t=>{
  const guidance='a'.repeat(1000);
  const exact=await review(t,{guidance,instruction:'b'.repeat(999)});
  assert.equal((await exact.broker()).runtimeNodes[0].instruction.length,2000);
  const over=await review(t,{guidance,instruction:'b'.repeat(1000)});
  await assert.rejects(over.broker,/2000 characters/);
});
