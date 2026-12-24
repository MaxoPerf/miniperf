// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {access,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse,stringify} from 'yaml';
import {compileJourney,freezeJourney,previewJourneyFreeze} from '@maxoperf/miniperf';
import {compileSteps} from '../dist/journey/compile.js';

const instruction='Perform checkout';
const formInputs={'#checkout-city':'Portland','#checkout-postal':'00010'};
const type=(css,value)=>({type:{css,value}});
const city=type('#checkout-city','Portland'),postal=type('#checkout-postal','00010');
const submit={click:{css:'#submit'}};
const actions=[city,postal,submit];
const document=ai=>stringify({scenarios:{shop:{steps:[{id:'checkout',ai}]}}});

async function setup(t,ai={instruction,formInputs}){
  const root=await mkdtemp(join(tmpdir(),'mp-form-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml'),lock=join(root,'shop.lock.yaml'),output=join(root,'reviewed');
  await writeFile(file,document(ai));
  const options={file,scenario:'shop',signal:t.signal,frozen:false};
  return {file,lock,root,output,options};
}

test('formInputs and form-inputs share one frozen review and retain exact input bytes',async t=>{
  const ai={instruction,action:['type','type','click'],formInputs};
  const {file,lock}=await setup(t,ai);
  let prompt;
  const result=await compileJourney(file,{signal:t.signal,compileProvider:{async compile(text){
    prompt=text;
    return [type('#checkout-city','__MINIPERF_LOCAL_INPUT__'),type('#checkout-postal','__MINIPERF_LOCAL_INPUT__'),submit];
  }}});
  assert.deepEqual(result.generated,['shop.checkout']);
  assert.ok(prompt.includes(instruction));
  for(const [selector,value] of Object.entries(formInputs)){
    assert.ok(prompt.includes(selector));
    assert.ok(!prompt.includes(value));
  }
  assert.match(prompt,/exactly once/i);
  assert.deepEqual(parse(await readFile(lock,'utf8')).scenarios.shop.steps[0].actions,actions);
  const {'formInputs':inputs,...rest}=ai;
  await writeFile(file,document({...rest,'form-inputs':inputs}));
  await compileJourney(file,{signal:t.signal,frozen:true});
  await writeFile(file,document({...ai,'form-inputs':inputs}));
  await assert.rejects(compileJourney(file,{signal:t.signal}),/formInputs.*form-inputs/);
});

test('repeating a literal in prompt guidance keeps it local',async t=>{
  const city='A.(B)[C]';
  const {file}=await setup(t,{instruction:'Enter the supplied city',action:'type',formInputs:{'#city':city},directives:['Use '+city+' exactly']});
  let prompt;
  await compileJourney(file,{signal:t.signal,compileProvider:{async compile(text){
    prompt=text;
    return [type('#city','__MINIPERF_LOCAL_INPUT__')];
  }}});
  assert.ok(!prompt.includes(city));
  assert.match(prompt,/Use __MINIPERF_LOCAL_INPUT__ exactly/);
});

test('short fixture values preserve ordinary selector guidance',async t=>{
  const {file}=await setup(t,{instruction:'Choose a matching address field',formInputs:{'#city':'a','#note':' '}});
  let prompt;
  await compileJourney(file,{signal:t.signal,compileProvider:{async compile(text){
    prompt=text;
    return ['#city','#note'].map(css=>type(css,'__MINIPERF_LOCAL_INPUT__'));
  }}});
  assert.match(prompt,/Choose __MINIPERF_LOCAL_INPUT__ matching address field/);
});

test('rejects missing, duplicate, swapped, alternate and unapproved type actions even with values in the instruction',async t=>{
  const {options,lock}=await setup(t);
  const steps=[{ai:{instruction:'Checkout in Portland 00010',formInputs}}];
  for(const output of [
    [submit],[city],[city,city,postal],[city,postal,type('#extra','Portland')],
    [type('#checkout-city','00010'),type('#checkout-postal','Portland')],
    [type('#checkout-city','Port'),postal],[type('#checkout-city','Portland '),postal],
    [{type:{locators:[{by:'css',value:'#checkout-city'}],value:'Portland'}},postal],
    [type('#checkout-city, #other','Portland'),postal]
  ])await assert.rejects(compileSteps(steps,{...options,provider:async()=>output}),/formInputs|unsafe/);
  await assert.rejects(compileSteps([{ai:instruction}],{...options,provider:async()=>actions}),/unsafe/);
  await assert.rejects(access(lock),{code:'ENOENT'});
});

test('refuses unsafe declarations and incompatible AI modes before any browser, model or tool access',async t=>{
  const {options,lock}=await setup(t);
  let calls=0;
  const provider=async()=>{calls++;return actions;};
  for(const value of [
    null,[],{},'#city',{'#x':1},{'#x':''},{'#x':'\r'},{'#x':'one\ntwo'},{'#x':'a\u2028b'},
    {'#x':'${secret.DEMO}'},{'#x':'${user.id}'},{'#x':'${env.FIXTURE}'},{'#password':'private'},
    {'#x':'Bearer private'},{'#x':'x'.repeat(8193)},{'input[type=text]':'private'},
    {'#x:hover':'private'},{'#x #y':'private'},{'#x, #y':'private'},
    Object.fromEntries(Array.from({length:41},(_,i)=>['#field-'+i,'demo']))
  ])await assert.rejects(compileSteps([{ai:{instruction,formInputs:value}}],{...options,provider}),e=>
    /formInputs|secret/.test(e.message)&&!/private/.test(e.message));
  for(const fields of [
    {mode:'runtime'},{compiled:actions},{input:'Portland'},{action:'assert'},
    {action:['type','click']},{tools:['shop.checkout']},{instruction:'Call shop.checkout'},{typo:true}
  ])await assert.rejects(compileSteps([{ai:{instruction,formInputs,...fields}}],{...options,provider}),/formInputs/);
  // Generated HTTP requests are never a browser form.
  await assert.rejects(compileSteps([{ai:{instruction,formInputs,allow:{origins:['http://shop.example'],methods:['POST']}}}],{
    ...options,api:true,provider,live:{async traverse(){calls++;}}
  }),/formInputs/);
  assert.equal(calls,0);
  await assert.rejects(access(lock),{code:'ENOENT'});
});

test('rechecks cached actions even with recomputed hashes and rejects changed inputs in frozen mode',async t=>{
  const {file,lock}=await setup(t);
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>actions}});
  const original=await readFile(lock,'utf8');
  for(const output of [[city,city,postal],[postal,submit],[type('#wrong','Portland'),postal]]){
    const changed=parse(original);
    const step=changed.scenarios.shop.steps[0];
    step.actions=output;
    step.outputHash='sha256:'+createHash('sha256').update(JSON.stringify(output)).digest('hex');
    await writeFile(lock,stringify(changed,{aliasDuplicateObjects:false}));
    for(const frozen of [true,false])
      await assert.rejects(compileJourney(file,{signal:t.signal,frozen}),/unsafe|formInputs/);
    await assert.rejects(previewJourneyFreeze(file),/unsafe|formInputs/);
  }
  await writeFile(lock,original);
  await writeFile(file,document({instruction,formInputs:{...formInputs,'#checkout-city':'Salem'}}));
  await assert.rejects(compileJourney(file,{signal:t.signal,frozen:true}),/stale/);
});

test('flow parameters cannot substitute into a public form input before authorization',async t=>{
  const {file,root}=await setup(t);
  await writeFile(file,stringify({scenarios:{shop:{steps:[{use:'./form.yaml',with:{city:'Portland'}}]}}}));
  await writeFile(join(root,'form.yaml'),stringify({steps:[{ai:{instruction,'form-inputs':{'#checkout-city':'${city}'}}}]}));
  await assert.rejects(compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>[city]}}),/formInputs/);
});

// feature: aiKeys/input
for(const generated of [[city],actions])test('freezes '+generated.length+' action(s) without carrying generation grants into the pin',async t=>{
  const inputs=generated.length===1?{'#checkout-city':'Portland'}:formInputs;
  const {file,output}=await setup(t,{instruction,mode:'compile-on-run','form-inputs':inputs});
  await compileJourney(file,{signal:t.signal,compileProvider:{compile:async()=>generated}});
  const preview=await previewJourneyFreeze(file);
  await freezeJourney(file,output,preview.revision);
  const pinned=join(output,preview.entry);
  const ai=parse(await readFile(pinned,'utf8')).scenarios.shop.steps[0].ai;
  assert.equal(ai.formInputs,undefined);
  assert.equal(ai['form-inputs'],undefined);
  assert.equal(ai.input,generated.length===1?'Portland':undefined);
  assert.deepEqual(ai.compiled,generated);
  await compileJourney(pinned,{signal:t.signal,frozen:true});
});

test('Chrome replays the reviewed public fields after freeze without sending them to a compiler again',{
  timeout:45000,skip:!process.env.MINIPERF_TEST_CHROME,
},async t=>{
  const {createServer}=await import('node:http');
  const {runJourney}=await import('@maxoperf/miniperf');
  const {file,output,root}=await setup(t);
  let visits=0,calls=0;
  const server=createServer((req,res)=>{
    if(req.url==='/')visits++;
    res.writeHead(200,{'content-type':'text/html'}).end(
      '<input id="checkout-city"><input id="checkout-postal"><button id="submit" onclick="document.querySelector(\'output\').textContent=Array.from(document.querySelectorAll(\'input\'), input=>input.value).join(\' / \')">Submit</button><output></output>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const go='http://127.0.0.1:'+server.address().port+'/';
  await writeFile(file,stringify({browser:{executablePath:process.env.MINIPERF_TEST_CHROME},
    scenarios:{shop:{steps:[{go},{id:'checkout',ai:{instruction,formInputs,mode:'compile-on-run'}},
      {assertText:{css:'output',expected:'Portland / 00010'}}]}}}));
  const signal=t.signal;
  await compileJourney(file,{signal,compileProvider:{async compile(){calls++;return actions;}}});
  const preview=await previewJourneyFreeze(file);
  const {entry}=await freezeJourney(file,output,preview.revision);
  assert.equal(visits,0);
  const result=await runJourney(join(output,entry),{signal,frozen:true,trustTools:true,directory:join(root,'results')});
  assert.equal(result.failed,0);
  assert.equal(result.completed,1);
  assert.equal(calls,1);
  assert.equal(visits,1);
});
