// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,freezeJourney,previewJourneyFreeze} from '@maxoperf/miniperf';
import {compileSteps} from '../dist/journey/compile.js';

const ai={instruction:'Perform checkout',data:'synthetic'};
const type=(css,value)=>({type:{css,value}});
const city=type('#checkout-city','Portland');
const order={click:{css:'#place-order'}};
const checkout=[type('#checkout-full-name','Demo Reader'),type('#checkout-address','123 Test Street'),
  city,type('#checkout-postal','97201'),type('#checkout-country','US'),type('#checkout-card','DEMO-4242'),
  type('#checkout-expiry','12/35'),type('#checkout-cvv','000'),order];

async function setup(t,request=ai){
  const root=await mkdtemp(join(tmpdir(),'mp-synthetic-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),lock=join(root,'shop.lock.yaml'),output=join(root,'copy');
  await writeFile(file,stringify({scenarios:{shop:{steps:[{id:'checkout',ai:request}]}}}));
  return {file,lock,output,options:{file,scenario:'shop',signal:t.signal,frozen:false}};
}

test('synthetic checkout stores only validated provider results and replays without a model',async t=>{
  const {file,lock}=await setup(t);
  let prompt;
  const result=await compileJourney(file,{signal:t.signal,compileProvider:{async compile(text){
    prompt=text;
    return checkout;
  }}});
  assert.deepEqual(result.generated,['shop.checkout']);
  assert.match(prompt,/Perform checkout/);
  assert.match(prompt,/synthetic/i);
  assert.match(prompt,/DEMO-/);
  assert.doesNotMatch(prompt,/Portland|checkout-city/);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,checkout);
  await compileJourney(file,{signal:t.signal,frozen:true});
});

test('rejects unsafe output, duplicate targets and unauthorized ordinary generation without publishing or leaking',async t=>{
  const {options,lock}=await setup(t);
  for(const output of [
    [order],[city,city],[type('#checkout-city','')],[type('#x','x'.repeat(257))],
    [type('#x, #y','private')],[{type:{locators:[{by:'id',value:'x'}],value:'private'}}],
    [type('#x','${secret.DEMO}')],[type('#x','${env.FIXTURE}')],[type('#x','a\nb')],
    [type('#password','private')],[type('#session-token','private')],[type('#apiKey','private')],
    [type('#x','Bearer private')],[type('#x','password=private')],[type('#x','sk-'+'a'.repeat(30))],
    [type('#x','4111111111111111')],[type('#x','4111 1111-1111 1111')],[type('#checkout-card','1234')],
    [type('#checkout-expiry','13/35')],[type('#checkout-cvv','123')],[type('#checkout-card','DEMO-12345')],
  ])await assert.rejects(compileSteps([{ai}],{...options,provider:async()=>output}),e=>
    /unsafe|synthetic|secret/.test(e.message)&&!/private|4111/.test(e.message));
  await assert.rejects(compileSteps([{ai:ai.instruction}],{...options,provider:async()=>checkout}),/unsafe/);
  await assert.rejects(access(lock),{code:'ENOENT'});
});

test('synthetic mode is explicit and confined to generated browser steps',async t=>{
  const {options,lock}=await setup(t);
  let calls=0;
  const provider=async()=>{calls++;return checkout;};
  for(const fields of [
    {data:'auto'},{data:true},{data:{}},{formInputs:{'#checkout-city':'Portland'}},{mode:'runtime'},
    {action:'assert'},{action:['click']},{compiled:checkout},{input:'private'},{tools:['shop.checkout']},
    {instruction:'Call shop.checkout'},{typo:'private'}
  ])await assert.rejects(compileSteps([{ai:{...ai,...fields}}],{...options,provider}),/synthetic|ai.data/);
  // Generated HTTP requests are never a browser form.
  await assert.rejects(compileSteps([{ai:{...ai,allow:{origins:['http://shop.example'],methods:['POST']}}}],
    {...options,api:true,provider,live:{async traverse(){calls++;}}}),/synthetic|ai.data/);
  assert.equal(calls,0);
  await assert.rejects(access(lock),{code:'ENOENT'});
});

test('tampering with synthetic data fails validation even after recomputing the action digest',async t=>{
  const {file,lock}=await setup(t);
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>checkout}});
  const content=parse(await readFile(lock,'utf8'));
  const step=content.scenarios.shop.steps[0];
  for(const action of [type('#password','private'),type('#x','${user.id}'),type('#card','4111111111111111')]){
    step.actions=[action];
    step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify(step.actions)).digest('hex');
    await writeFile(lock,stringify(content));
    for(const frozen of [false,true])await assert.rejects(compileJourney(file,{signal:t.signal,frozen}),/unsafe|synthetic/);
    await assert.rejects(previewJourneyFreeze(file),/unsafe|synthetic/);
  }
});

test('fresh synthesis can change values and a reviewed copy retains the last values without generation rights',async t=>{
  const {file,output}=await setup(t,{...ai,mode:'compile-on-run',action:['type','type','click']});
  let calls=0;
  const compileProvider={compile:async()=>[type('#card','DEMO-000'+(++calls)),type('#expiry','03/38'),order]};
  for(let i=0;i<2;i++)await compileJourney(file,{signal:t.signal,compileProvider});
  const preview=await previewJourneyFreeze(file);
  await freezeJourney(file,output,preview.revision);
  const pinned=join(output,preview.entry);
  const frozen=parse(await readFile(pinned,'utf8')).scenarios.shop.steps[0].ai;
  assert.equal(frozen.data,undefined);
  assert.equal(frozen.compiled[0].type.value,'DEMO-0002');
  await compileJourney(pinned,{signal:t.signal,frozen:true});
  assert.equal(calls,2);
});
