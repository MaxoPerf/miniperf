import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse, stringify} from 'yaml';
import {compileSteps} from '../dist/journey/compile.js';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'journey-compile-'));
  t.after(() => rmSync(root, {recursive:true, force:true}));
  const controller = new AbortController();
  const file = join(root, 'cart.yaml');
  writeFileSync(file, 'scenarios: {}');
  return {
    lock: join(root,'cart.lock.yaml'), controller,
    options:{file,scenario:'cart',frozen:false,signal:controller.signal}
  };
}

test('explicit actions compile offline in nested blocks and runtime instructions remain live', async t => {
  const {options,lock} = setup(t);
  const runtime = {ai:{instruction:'Does the product show a red dress?',mode:'runtime',action:'assert'}};
  const source = [{transaction:'Buy',steps:[{ai:'Go to https://shop.example/'},{ai:'Click CSS #buy'},runtime]}];
  const result = await compileSteps(source, options);
  assert.deepEqual(result,[{transaction:'Buy',steps:[{go:'https://shop.example/'},{click:{css:'#buy'}},runtime]}]);
  const before = readFileSync(lock,'utf8');
  assert.equal(parse(before).version,1);
  assert.ok(!before.includes('red dress'));
  assert.deepEqual(await compileSteps(source,{...options,frozen:true}),result);
  assert.equal(readFileSync(lock,'utf8'),before);
});

test('offline frozen replay binds prior actions, scenario, dependencies and outputs', async t => {
  const {options,lock} = setup(t);
  const frozen = {...options,frozen:true};
  const steps = [{go:'https://app.example'},{id:'open',ai:'Choose cart'}];
  const provider = async () => [{click:{role:'button',name:'Cart'}}];
  await assert.rejects(compileSteps(steps,frozen),/frozen/i);
  const result = await compileSteps(steps,{...options,provider});
  await compileSteps(steps,{...options,scenario:'other',provider});
  assert.deepEqual(await compileSteps(steps,frozen),result);
  await assert.rejects(compileSteps([{go:'https://other.example'},steps[1]],frozen),/frozen/i);
  await assert.rejects(compileSteps(steps,{...frozen,dependencies:{flow:'new'}}),/frozen/i);
  await assert.rejects(compileSteps(steps.slice(0,1),frozen),/frozen/i);
  const original = readFileSync(lock,'utf8');
  writeFileSync(lock,original.replace('Cart','Different'));
  await assert.rejects(compileSteps(steps,frozen),/invalid|digest|modified/i);
});

test('incremental compilation reuses only applicable actions and compile-on-run always resolves again', async t => {
  const {options} = setup(t);
  const calls = [];
  const provider = async input => {
    calls.push(input);
    return [{click:{css:'#confirm'}}];
  };
  const lines = [{ai:'Open cart'},{ai:'Confirm order'},{ai:{mode:'compile-on-run',instruction:'Dismiss dialog'}}];
  await compileSteps(lines,{...options,provider});
  await compileSteps([lines[0],{ai:'Submit order'},lines[2]],{...options,provider});
  assert.deepEqual(calls,['Open cart','Confirm order','Dismiss dialog','Submit order','Dismiss dialog']);
  await assert.rejects(compileSteps(lines,{...options,provider,frozen:true}),/frozen/i);
  assert.equal(calls.length,5);
});

test('unsafe outputs, literal credentials, aborts and provider failures cannot publish or leak', async t => {
  const {options,lock,controller} = setup(t);
  const source = [{ai:'Open cart'}];
  await assert.rejects(compileSteps(source,options),/provider/i);
  for (const actions of [[],[{script:'oops'}],[{go:'https://unexpected.example'}],
    [{click:{css:'#ok'},call:'hidden'}],[{type:{css:'input',value:'${secret.ACCESS}'}}]]) {
    await assert.rejects(compileSteps(source,{...options,provider:async()=>actions}),/invalid|unsafe/i);
  }
  await assert.rejects(compileSteps([{ai:'Type "private" into the password field'}],{...options,provider:async()=>assert.fail()}),/secret/i);
  await assert.rejects(compileSteps(source,{...options,provider:async()=>{throw Error('private');}}),e=>!e.message.includes('private'));
  await assert.rejects(compileSteps(source,{...options,provider:async()=>{controller.abort();return [{click:{css:'#cart'}}];}}),{name:'AbortError'});
  assert.equal(existsSync(lock),false);
});

test('rejects mixed executable fields and secrets before provider dispatch',async t=>{
  const {options,lock}=setup(t);
  let calls=0;
  const provider=async()=>{calls++;return [{click:{css:'#save'}}];};
  for (const step of [
    {ai:'Select cart',call:'shop.mutate'},
    {ai:{instruction:'Save',directives:['Authorization: Bearer private']}},
    {ai:'Look at https://name:password@shop.example/private'},
    {ai:'Review https://shop.example/login?token=private'}
  ]) await assert.rejects(compileSteps([step],{...options,provider}),/unsupported|secret/i);
  assert.equal(calls,0);
  assert.equal(existsSync(lock),false);
});

test('rejects obsolete provider work if source changes during compilation',async t=>{
  const {options,lock}=setup(t);
  const provider=async()=>{
    writeFileSync(options.file,'changed');
    return [{click:{css:'#save'}}];
  };
  await assert.rejects(compileSteps([{ai:'Save'}],{...options,provider}),/changed/i);
  assert.equal(existsSync(lock),false);
});

test('directive context reaches provider and a cancelled compilation never waits for a stalled provider',async t=>{
  const {options,controller,lock}=setup(t);
  let input;
  const provider=async request=>{
    input=request;
    queueMicrotask(()=>controller.abort());
    return new Promise(()=>{});
  };
  const ai={instruction:'Identify cart',directives:['Prefer semantic roles']};
  await assert.rejects(compileSteps([{ai}],{...options,provider}),{name:'AbortError'});
  assert.equal(input,'Prefer semantic roles\nIdentify cart');
  assert.equal(existsSync(lock),false);
});

test('preview can inspect compiled actions without writing or invoking a provider', async t=>{
  const {options,lock}=setup(t);
  const preview={...options,preview:true,provider:async()=>assert.fail('provider invoked')};
  assert.deepEqual(await compileSteps([{ai:'Click #go'}],preview),[{click:{css:'#go'}}]);
  assert.equal(existsSync(lock),false);
  const lines=[{id:'review',ai:'Choose cart'}];
  await assert.rejects(compileSteps(lines,preview),/provider/i);
  const result=await compileSteps(lines,{...options,provider:async()=>[{click:{css:'#cart'}}]});
  const before=readFileSync(lock,'utf8');
  assert.deepEqual(await compileSteps(lines,preview),result);
  await compileSteps([{ai:'Click #different'}],preview);
  assert.equal(readFileSync(lock,'utf8'),before);
});

test('step recompiles only the selected AI line and invalidates dependent work',async t=>{
  const {options,lock}=setup(t);
  const calls=[];
  let css='#cart';
  const provider=async input=>{
    calls.push(input);
    return [{click:{css}}];
  };
  const lines=[{ai:'Sign in'},{transaction:'buy',steps:[{id:'cart',ai:'Go shopping'},{ai:'Pay'}]}];
  const result=await compileSteps(lines,{...options,provider});
  calls.length=0;
  const before=readFileSync(lock,'utf8');
  const partial=await compileSteps(lines,{...options,provider,step:'cart'});
  assert.deepEqual(calls,['Go shopping']);
  assert.deepEqual(partial,[result[0],{transaction:'buy',steps:[result[1].steps[0]]}]);
  assert.equal(readFileSync(lock,'utf8'),before);
  css='#other';
  await compileSteps(lines,{...options,provider,step:'steps[1].steps[0]'});
  await assert.rejects(compileSteps(lines,{...options,frozen:true}),/frozen/i);
  calls.length=0;
  await compileSteps(lines,{...options,provider,changed:true});
  assert.deepEqual(calls,['Pay']);
  await compileSteps(lines,{...options,frozen:true});
});

test('until stops across branches at a leaf ordinal and incomplete locks cannot run frozen',async t=>{
  const {options}=setup(t);
  const lines=[{if:true,then:[{go:'https://shop.example/'},{ai:'Click #cart'}],else:[{ai:'Cancel order'}]},{ai:'Pay'}];
  const prefix=await compileSteps(lines,{...options,until:'2'});
  assert.deepEqual(prefix,[{if:true,then:[{go:'https://shop.example/'},{click:{css:'#cart'}}],else:[]}]);
  await assert.rejects(compileSteps(lines,{...options,frozen:true}),/frozen/i);
  await assert.rejects(compileSteps(lines,{...options,step:'4'}),/prerequisite/i);
});

test('invalid selectors and incompatible options fail before inference or lock publication',async t=>{
  const {options,lock}=setup(t);
  const steps=[{id:'hello',ai:'Go shopping'}];
  for(const flags of [{step:'absent'},{until:'0'},{step:'hello',until:'hello'},{step:'hello',changed:true},{step:'1',frozen:true},{until:'1',frozen:true}]) {
    await assert.rejects(compileSteps(steps,{...options,...flags,provider:async()=>assert.fail()}),/selector|frozen|select|cannot/i);
  }
  assert.equal(existsSync(lock),false);
});

test('tampering with a native lock entry cannot disguise a model action as native',async t=>{
  const {options,lock}=setup(t);
  const steps=[{ai:'Choose cart'}];
  await compileSteps(steps,{...options,provider:async()=>[{click:{css:'#cart'}}]});
  const doc=parse(readFileSync(lock,'utf8'));
  doc.scenarios.cart.steps[0].provider='native';
  writeFileSync(lock,stringify(doc));
  await assert.rejects(compileSteps(steps,{...options,preview:true}),/modified|invalid/i);
});

test('non-AI dependency locks are required on frozen runs and identify drift by path',async t=>{
  const {options,lock}=setup(t);
  const steps=[{go:'https://shop.example/'}];
  const a='a'.repeat(64), b='sha256:'+'b'.repeat(64);
  const dependencyHashes={'pages/home.yaml':a,'flows/login.yaml':b,'tools/shop.mjs':a};
  await compileSteps(steps,{...options,dependencyHashes:{},frozen:true});
  await compileSteps(steps,{...options,dependencyHashes,preview:true});
  assert.equal(existsSync(lock),false);
  await assert.rejects(compileSteps(steps,{...options,dependencyHashes,frozen:true}),/frozen.*missing.*flows\/login.yaml/);
  await compileSteps(steps,{...options,dependencyHashes});
  const before=readFileSync(lock,'utf8');
  assert.deepEqual(parse(before).scenarios.cart.dependencyHashes,dependencyHashes);
  await compileSteps(steps,{...options,dependencyHashes:Object.fromEntries(Object.entries(dependencyHashes).reverse()),frozen:true});
  const next={'flows/login.yaml':a,'tools/shop.mjs':a,'pages/cart.yaml':b};
  await assert.rejects(compileSteps(steps,{...options,dependencyHashes:next,frozen:true}),e=>{
    assert.match(e.message,/changed.*flows\/login.yaml/);
    assert.match(e.message,/removed.*pages\/home.yaml/);
    assert.match(e.message,/added.*pages\/cart.yaml/);
    assert.doesNotMatch(e.message,/shop.mjs|a{64}|b{64}/);
    return true;
  });
  await assert.rejects(compileSteps(steps,{...options,frozen:true}),/removed.*pages\/home.yaml/);
  await compileSteps(steps,{...options,dependencyHashes:next,preview:true});
  assert.equal(readFileSync(lock,'utf8'),before);
});

test('AI dependency hashes preserve incremental reuse until a scenario input changes',async t=>{
  const {options,lock}=setup(t);
  const source=[{ai:'Find cart'}];
  const calls=[];
  const provider=async input=>{calls.push(input);return [{click:{css:'#cart'}}];};
  const first={'a.yaml':'a'.repeat(64),'b.yaml':'b'.repeat(64)};
  await compileSteps(source,{...options,dependencyHashes:first,provider});
  await compileSteps(source,{...options,dependencyHashes:{'b.yaml':first['b.yaml'],'a.yaml':first['a.yaml']},provider,changed:true});
  assert.equal(calls.length,1);
  const second={...first,'a.yaml':'c'.repeat(64)};
  await compileSteps(source,{...options,dependencyHashes:second,provider,changed:true});
  assert.equal(calls.length,2);
  assert.deepEqual(parse(readFileSync(lock,'utf8')).scenarios.cart.dependencyHashes,second);
  await compileSteps(source,{...options,dependencyHashes:second,frozen:true});
});

test('explicit indicator waits bind the condition and timeout, with no automatic extra steps',async t=>{
  const {options}=setup(t);
  const source=[
    {ai:'Click CSS #buy'},
    {ai:'Wait for CSS #spinner to disappear'},
    {ai:'Wait for .next to be clickable within 750ms'},
    {ai:'Click CSS .next'}
  ];
  const expected=[
    {click:{css:'#buy'}},
    {wait:{css:'#spinner',condition:'notvisible',timeout:'30s'}},
    {wait:{css:'.next',condition:'clickable',timeout:'750ms'}},
    {click:{css:'.next'}}
  ];
  assert.deepEqual(await compileSteps(source,options),expected);
  assert.deepEqual(await compileSteps(source,{...options,frozen:true}),expected);
  const provider=async()=>[{wait:{css:'#processing',condition:'notpresent',timeout:'900s'}}];
  await assert.rejects(compileSteps([{ai:'Wait until processing finishes'}],{...options,provider}),/invalid or unsafe/);
});

// feature: aiKeys/action
test('low-level compiler rejects a null runtime action before scheduling inference',async t=>{
  const {options,lock}=setup(t);
  let calls=0;
  await assert.rejects(compileSteps([{ai:'Choose a product'},{ai:{mode:'runtime',action:null,instruction:'Check it'}}],
    {...options,provider:async()=>{calls++;return [{click:{css:'#book'}}];}}),/runtime action/);
  assert.equal(calls,0);
  assert.equal(existsSync(lock),false);
});

test('runtime defaults to assert without inferring permission from imperative text',async t=>{
  const {options}=setup(t);
  const source=[{ai:'Click Buy',mode:'runtime'},{ai:{mode:'runtime',instruction:'Check photo'}}];
  const before=structuredClone(source);
  const nodes=[];
  const steps=await compileSteps(source,{...options,onRuntimeStep:(_step,_path,action)=>nodes.push(action)});
  assert.deepEqual(nodes,['assert','assert']);
  assert.deepEqual(steps.map(s=>s.ai.action),nodes);
  assert.deepEqual(source,before);
});

test('auto lets a compiler defer only an isolated visual assertion and preserves it on frozen replay',async t=>{
  const {options,lock}=setup(t);
  const instruction='Verify the photo shows a person facing a mountain lake.';
  const source=[{ai:instruction}];
  const generated=[{runtime:'assert'}];
  const nodes=[];
  const settings={...options,provider:async()=>generated,onRuntimeStep:(_,path,kind)=>nodes.push([path,kind])};
  const expected=[{ai:{instruction,mode:'runtime',action:'assert'}}];
  assert.deepEqual(await compileSteps(source,settings),expected);
  assert.deepEqual(parse(readFileSync(lock,'utf8')).scenarios.cart.steps[0].actions,generated);
  assert.deepEqual(await compileSteps(source,{...settings,frozen:true,provider:undefined}),expected);
  assert.deepEqual(nodes,[['steps[0]','assert'],['steps[0]','assert']]);
  for(const ai of [{mode:'compiled'},{mode:'compile-on-run'},{action:'act'},{input:'x'},{tools:['inventory']}])
    await assert.rejects(compileSteps([{ai:{instruction,...ai}}],settings));
  for(const output of [[{runtime:'act'}],[{runtime:'assert',instruction:'other'}],[...generated,{click:{css:'button'}}]])
    await assert.rejects(compileSteps([{ai:instruction+' Again'}],{...settings,provider:async()=>output}));
});

test('a partial compile with an unchanged prefix keeps the reviewed tail entries',async t=>{
  const {options,lock}=setup(t);
  const click=input=>[{click:{css:'#'+input.replace(/\W/g,'')}}];
  const lines=[{ai:'Open cart'},{ai:'Confirm order'},{ai:'Pay now'},{ai:'Print receipt'}];
  await compileSteps(lines,{...options,provider:async i=>click(i)});
  const full=parse(readFileSync(lock,'utf8')).scenarios.cart.steps;
  const edited=[...lines.slice(0,3),{ai:'Print invoice'}];
  await compileSteps(edited,{...options,provider:async i=>click(i),until:'2'});
  const partial=parse(readFileSync(lock,'utf8')).scenarios.cart;
  assert.ok(partial.sourceHash.startsWith('partial:'));
  assert.deepEqual(partial.steps,full);
  const calls=[];
  await compileSteps(edited,{...options,provider:async i=>{calls.push(i);return click(i);},changed:true});
  assert.deepEqual(calls,['Print invoice']);
});

test('a partial compile whose prefix changed drops the stale tail',async t=>{
  const {options,lock}=setup(t);
  const click=input=>[{click:{css:'#'+input.replace(/\W/g,'')}}];
  const lines=[{ai:'Open cart'},{ai:'Confirm order'},{ai:'Pay now'}];
  await compileSteps(lines,{...options,provider:async i=>click(i)});
  await compileSteps([lines[0],{ai:'Edit order'},lines[2]],{...options,provider:async i=>click(i),until:'2'});
  assert.equal(parse(readFileSync(lock,'utf8')).scenarios.cart.steps.length,2);
});

test('changed recompiles a line whose directives changed, and only from that line',async t=>{
  const {options}=setup(t);
  const calls=[];
  const provider=async input=>{calls.push(input);return [{click:{css:'#cart'}}];};
  const lines=directive=>[{ai:'Sign in'},{ai:{instruction:'Go shopping',directives:[directive]}}];
  await compileSteps(lines('Use the header'),{...options,provider});
  calls.length=0;
  await compileSteps(lines('Use the header'),{...options,provider,changed:true});
  assert.deepEqual(calls,[]);
  await assert.rejects(compileSteps(lines('Use the footer'),{...options,frozen:true}),/frozen|stale/i);
  await compileSteps(lines('Use the footer'),{...options,provider,changed:true});
  assert.equal(calls.length,1);
  assert.match(JSON.stringify(calls[0]),/Go shopping/);
});
