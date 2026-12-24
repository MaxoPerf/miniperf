// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse, stringify} from 'yaml';
import {compileSteps} from '../dist/journey/compile.js';
import {reader} from './helpers-reader.mjs';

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

test('explicit English actions need a provider once, replay offline in nested blocks and runtime instructions remain live', async t => {
  const {options,lock} = setup(t);
  const runtime = {ai:{instruction:'Does the product show a red dress?',mode:'runtime',action:'assert'}};
  const source = [{transaction:'Buy',steps:[{ai:'Go to https://shop.example/'},{ai:'Click CSS #buy'},runtime]}];
  await assert.rejects(compileSteps(source, options),/needs an AI provider/);
  assert.equal(existsSync(lock),false);
  const result = await compileSteps(source, {...options,provider:reader.compile});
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
  assert.deepEqual(calls.map(c=>c.split('\n').pop()),['Open cart','Confirm order','Dismiss dialog','Submit order','Dismiss dialog']);
  await assert.rejects(compileSteps(lines,{...options,provider,frozen:true}),/frozen/i);
  assert.equal(calls.length,5);
});

test('unsafe outputs, literal credentials, aborts and provider failures cannot publish or leak', async t => {
  const {options,lock,controller} = setup(t);
  const source = [{ai:'Open cart'}];
  await assert.rejects(compileSteps(source,options),/provider/i);
  for (const actions of [[],[{script:'oops'}],[{go:'https://unexpected.example'}],
    [{click:{css:'#ok'},call:'hidden'}],[{type:{css:'input',value:'${secret.ACCESS}'}}]]) {
    await assert.rejects(compileSteps(source,{...options,provider:async()=>actions}),/invalid|unsafe|no actions/i);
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
  await assert.rejects(compileSteps([{ai:'Click #go'}],preview),/needs an AI provider/);
  assert.equal(existsSync(lock),false);
  const known=setup(t);
  await compileSteps([{ai:'Click #go'}],{...known.options,provider:reader.compile});
  assert.deepEqual(await compileSteps([{ai:'Click #go'}],{...known.options,preview:true,provider:preview.provider}),[{click:{css:'#go'}}]);
  const lines=[{id:'review',ai:'Choose cart'}];
  await assert.rejects(compileSteps(lines,preview),/provider/i);
  const result=await compileSteps(lines,{...options,provider:async()=>[{click:{css:'#cart'}}]});
  const before=readFileSync(lock,'utf8');
  assert.deepEqual(await compileSteps(lines,preview),result);
  await assert.rejects(compileSteps([{ai:'Click #different'}],preview),/needs an AI provider/);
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
  assert.deepEqual(calls.map(c=>c.split('\n').pop()),['Go shopping']);
  assert.deepEqual(partial,[result[0],{transaction:'buy',steps:[result[1].steps[0]]}]);
  assert.equal(readFileSync(lock,'utf8'),before);
  css='#other';
  await compileSteps(lines,{...options,provider,step:'steps[1].steps[0]'});
  await assert.rejects(compileSteps(lines,{...options,frozen:true}),/frozen/i);
  calls.length=0;
  await compileSteps(lines,{...options,provider,changed:true});
  assert.deepEqual(calls.map(c=>c.split('\n').pop()),['Pay']);
  await compileSteps(lines,{...options,frozen:true});
});

test('until stops across branches at a leaf ordinal and incomplete locks cannot run frozen',async t=>{
  const {options}=setup(t);
  const lines=[{if:true,then:[{go:'https://shop.example/'},{ai:'Click #cart'}],else:[{ai:'Cancel order'}]},{ai:'Pay'}];
  const prefix=await compileSteps(lines,{...options,until:'2',provider:reader.compile});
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
  assert.deepEqual(await compileSteps(source,{...options,provider:reader.compile}),expected);
  assert.deepEqual(await compileSteps(source,{...options,frozen:true}),expected);
  const provider=async()=>[{wait:{css:'#processing',condition:'notpresent',timeout:'900s'}}];
  await assert.rejects(compileSteps([{ai:'Wait until processing finishes'}],{...options,provider}),/invalid or unsafe/);
});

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
  assert.deepEqual(calls.map(c=>c.split('\n').pop()),['Print invoice']);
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

// A browser pass with a scripted browser: the compiler decides, the driver only looks and acts.
function driver({paths=['steps[0]'],forced=true,evidence={}}={}) {
  const seen={traversed:0,asked:[],executed:[]};
  return {seen,live:{forced,
    async traverse(dispatch){seen.traversed++;for(const path of paths)await dispatch(path,{});},
    async resolveClick(){},
    async evidence(done){
      seen.asked.push(done);
      return {url:'http://shop.example/',targets:[{role:'button',name:'Continue'}],
        forms:[{css:'#full-name',type:'text',label:'Full name'},{css:'#card',type:'text',label:'Card'}],
        headings:[{css:'h1'}],...(done&&{done}),...evidence};
    },
    async execute(step){const {id:_,...action}=step;seen.executed.push(action);},
  }};
}
const consent={allowGenerated:true,sharePage:true};
const next={continue:true},end={done:true};
const press={click:{role:'button',name:'Continue'}};
const fill={type:{css:'#full-name',value:'Demo Reader'}};
const script=(...replies)=>{
  const calls=[];
  return {calls,provider:async(prompt,tools,page,sequence)=>{calls.push({prompt,page,sequence});return replies[calls.length-1];}};
};

test('a browser pass needs allowGenerated and sharing before any browser step, then runs synthetic and public forms', async t => {
  for(const form of [{data:'synthetic'},{formInputs:{'#full-name':'Demo Reader'}}]){
    const {options,lock}=setup(t);
    const source=[{ai:{instruction:'Fill the checkout form',...form}}];
    const {provider,calls}=script([fill,next],[press,end]);
    for(const flags of [{},{sharePage:true},{allowGenerated:true,sharePage:false}]){
      const {live,seen}=driver();
      await assert.rejects(compileSteps(source,{...options,...flags,live,provider}),/cart\.steps\[0\].*needs to see the page/);
      assert.equal(seen.traversed,0);
    }
    assert.equal(calls.length,0);
    assert.equal(existsSync(lock),false);
    const {live,seen}=driver();
    // Sharing is on unless it is turned off.
    await compileSteps(source,{...options,allowGenerated:true,live,provider});
    assert.deepEqual(seen.executed,[fill,press]);
    assert.deepEqual(parse(readFileSync(lock,'utf8')).scenarios.cart.steps[0].actions,[fill,press]);
    assert.deepEqual(seen.asked,[[],[fill]]);
  }
  const {options}=setup(t);
  await assert.rejects(compileSteps([{ai:{instruction:'Buy',data:'synthetic',allow:{origins:['http://a.example'],methods:['POST']}}}],
    {...options,...consent,api:true,live:driver().live,provider:async()=>[]}),/synthetic|ai\.data/);
});

test('a later round with a real card number or a secret field is rejected before it runs', async t => {
  for(const bad of [{type:{css:'#card',value:'4111111111111111'}},{type:{css:'#card',value:'123'}},{type:{css:'#password',value:'x'}}]){
    const {options,lock}=setup(t);
    const {live,seen}=driver();
    const {provider}=script([fill,next],[bad,end]);
    await assert.rejects(compileSteps([{ai:{instruction:'Pay now',data:'synthetic'}}],{...options,...consent,live,provider}),/unsafe|a password is never written/);
    assert.deepEqual(seen.executed,[fill]);
    assert.equal(existsSync(lock),false);
  }
});

test('generated selectors and expectations come from the evidence or are written in the source', async t => {
  const click={click:{css:'#buy'}};
  const check=(css,expected)=>({assertText:{css,expected}});
  const run=async(instruction,reply,extra={})=>{
    const {options}=setup(t);
    const {live,seen}=driver();
    await compileSteps([{ai:{instruction,...extra}}],{...options,...consent,live,provider:async()=>reply});
    return seen;
  };
  await assert.rejects(run('Buy the book',[click,end]),/selector/);
  await run('Buy the book',[click,end],{directives:['The button is #buy.']});
  await run('Buy the book',[{click:{locators:[{by:'id',value:'buy'}]}},end],{directives:['Use `#buy` here']});
  for(const bad of [{click:{label:'Continue'}},{click:{text:'Continue'}},{click:{testId:'x'}},{click:{role:'button',name:'Missing'}}])
    await assert.rejects(run('Buy the book with #buy',[bad,end]),/selector|unsafe/);
  await assert.rejects(run('Show $73.42 in css output',[check('output','73.42'),end]),/text the source does not state/);
  await assert.rejects(run('Show the total in css output',[check('output','$73.42'),end]),/text the source does not state/);
  await assert.rejects(run('Show Total on the button',[check('button','Total'),end]),/selector/);
  await assert.rejects(run('Show Total in my#total',[check('#total','Total'),end]),/selector/);
  await run('Show $73.42 in css output.',[check('output','$73.42'),end]);
  await run('Show Total in `[data-testid="x"]`',[check('[data-testid="x"]','Total'),end]);
  await assert.rejects(run('Verify the total in css h1',[press,end]),/only assert or wait/);
  for(const ending of ['Verify that.','Verify please.','Please verify it.']){
    await run('Show $73.42 in css output. '+ending,[check('output','$73.42'),end]);
    await assert.rejects(run('Click the Continue button. '+ending,[press]),/no assertion checks/);
  }
  await assert.rejects(run('Buy the book',[press,end],{directives:['Verify $73.42 in #total']}),/no assertion checks "Verify \$73\.42/);
  await assert.rejects(run('Buy the book',[press,end],{directives:['- Verify $73.42 in #total']}),/no assertion checks/);
  await assert.rejects(run('Buy the book',[press,end],{directives:['1. Assert $73.42 in #total']}),/no assertion checks/);
  await assert.rejects(run('Click the Continue button. Verify Cart in h1.',[press]),/action: \[click, assertText\]/);
  const warnings=[];
  const {options}=setup(t);
  await compileSteps([{ai:{instruction:'Buy the book. Check the Cart',directives:['Verify Paid']}}],{...options,...consent,
    live:driver().live,onWarning:m=>warnings.push(m),resolution:[{path:'steps[0]',guidance:[{scope:'temporary',text:'Verify Paid'}]}],
    provider:async()=>[press,end]});
  assert.equal(warnings.length,2);
  // A declared check needs no page.
  const assertOnly=setup(t);
  const declared=driver();
  await compileSteps([{ai:{action:'assert',instruction:'Verify Cart in css h1'}}],{...assertOnly.options,allowGenerated:true,
    live:declared.live,provider:async(_,__,page)=>{assert.equal(page,undefined);return [check('h1','Cart')];}});
  assert.deepEqual(declared.seen.asked,[]);
});

test('a line that verifies only in its last round passes', async t => {
  const {options}=setup(t);
  const {live,seen}=driver();
  const {provider}=script([press,next],[{assertText:{css:'h1',expected:'Paid'}},end]);
  await compileSteps([{ai:'Buy the book. Verify Paid in the heading'}],{...options,...consent,live,provider});
  assert.equal(seen.executed.length,2);
});

test('cached, pinned, offline and frozen actions are not held to the browser pass rules', async t => {
  const {options,lock}=setup(t);
  const source=[{ai:'Buy the book. Verify Paid'},{ai:{instruction:'Verify it',compiled:{click:{css:'#unwritten'}}}}];
  const reply=[{click:{css:'#unwritten'}}];
  await compileSteps(source,{...options,provider:async()=>reply});
  const before=readFileSync(lock,'utf8');
  const {live,seen}=driver({paths:['steps[0]','steps[1]']});
  await compileSteps(source,{...options,...consent,live,provider:async()=>assert.fail()});
  await compileSteps(source,{...options,frozen:true});
  assert.equal(seen.executed.length,2);
  assert.deepEqual(seen.asked,[]);
  assert.equal(readFileSync(lock,'utf8'),before);
});

test('round replies need exactly one marker and stay within ten rounds and forty actions', async t => {
  const source=[{ai:'Buy the book'}];
  const fails=async(replies,message,executed)=>{
    const {options,lock}=setup(t);
    const {live,seen}=driver();
    let round=0;
    await assert.rejects(compileSteps(source,{...options,...consent,live,provider:async()=>replies(round++)}),message);
    assert.equal(seen.executed.length,executed);
    assert.equal(existsSync(lock),false);
  };
  for(const reply of [[press],[press,next,end],[next],[],{steps:[press]}])await fails(()=>reply,/invalid_response|no actions/,0);
  await fails(()=>[end],/compile provider returned no actions$/,0);
  await fails(()=>[press,next],/10 rounds/,9);
  await fails(round=>[...Array(round?21:20).fill(press),next],/more than 40 actions/,20);
});

test('click, tool and sequence lines take one call and one plain action list', async t => {
  for(const [step,reply,message] of [
    [{ai:'Click the continue control'},[press,press],/exactly one click or press/],
    [{ai:'Click the continue control'},[press,end],/unsafe/],
    [{ai:{instruction:'Buy with #buy',tools:['shop.find']}},[{click:{css:'#buy'}},end],/unsafe/],
    [{ai:{instruction:'Buy',action:['click','click']}},[press,press,end],/unsafe/],
  ]){
    const {options}=setup(t);
    const {provider,calls}=script(reply);
    await assert.rejects(compileSteps([step],{...options,...consent,live:driver().live,provider,
      toolAccess:()=>({names:['shop.find'],call:async()=>({})})}),message);
    assert.equal(calls.length,1);
    assert.equal(calls[0].page?.done,undefined);
  }
});

test('a tool line gets no page, needs no --share-page and is reported', async t => {
  const {options}=setup(t);
  const warnings=[];
  const {live,seen}=driver();
  await compileSteps([{ai:{instruction:'Buy with #buy',tools:['shop.find']}}],{...options,allowGenerated:true,live,
    onWarning:m=>warnings.push(m),toolAccess:()=>({names:['shop.find'],call:async()=>({})}),
    provider:async(_,__,page)=>{assert.equal(page,undefined);return [{click:{css:'#buy'}}];}});
  assert.deepEqual(seen.asked,[]);
  assert.deepEqual(warnings,[]);
});

test('a deferred runtime pin is never executed in the browser pass, a source runtime step still is', async t => {
  const {options}=setup(t);
  const warnings=[];
  const {live,seen}=driver();
  await compileSteps([{ai:'Does the cart look right?'}],{...options,...consent,live,evaluateRuntime:true,
    onWarning:m=>warnings.push(m),provider:async()=>[{runtime:'assert'},end]});
  assert.deepEqual(seen.executed,[]);
  assert.match(warnings.join(),/not checked/);
  const source={driver:driver({paths:['steps[0]']})};
  await compileSteps([{ai:{instruction:'Does it look right?',mode:'runtime',action:'assert'}}],
    {...options,live:source.driver.live,evaluateRuntime:true});
  assert.equal(source.driver.seen.executed.length,1);
});

test('a page-capable line the browser pass could not show is reported, assert-only lines are not', async t => {
  const {options}=setup(t);
  const warnings=[];
  const {live}=driver({forced:false,paths:[]});
  await compileSteps([{ai:'Buy with #buy'},{ai:{action:'assert',instruction:'Verify Cart in css h1'}}],{...options,...consent,live,
    onWarning:m=>warnings.push(m),provider:async(_,__,page)=>page===undefined&&_.includes('Verify')?[{assertText:{css:'h1',expected:'Cart'}}]:[{click:{css:'#buy'}}]});
  assert.equal(warnings.filter(m=>/without page evidence/.test(m)).length,1);
});

test('a visual assertion is pinned in a browser pass without being run', async t => {
  const {options,lock}=setup(t);
  const source=[{ai:'Does the cart look right?'}];
  const warnings=[];
  const settings={...options,...consent,onWarning:m=>warnings.push(m)};
  for(const reply of [[{runtime:'assert'},end],undefined]){
    const {live,seen}=driver();
    await compileSteps(source,{...settings,live,provider:async()=>reply??assert.fail()});
    assert.deepEqual(seen.executed,[]);
    assert.deepEqual(parse(readFileSync(lock,'utf8')).scenarios.cart.steps[0].actions,[{runtime:'assert'}]);
  }
  assert.equal(warnings.filter(m=>/not checked/.test(m)).length,2);
});

test('an empty reply names the step and says how to proceed without exposing the reply', async t => {
  const {options}=setup(t);
  await assert.rejects(compileSteps([{ai:'Buy the book'}],{...options,provider:async()=>[]}),
    {message:'cart.steps[0]: compile provider returned no actions. Add explicit selectors to the line, or use --allow-generated so compile can read them from the page.'});
  await assert.rejects(compileSteps([{ai:'Buy the book'}],{...options,...consent,live:driver().live,provider:async()=>[end]}),
    {message:'cart.steps[0]: compile provider returned no actions'});
});
