// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {stringify} from 'yaml';
import {compileJourney,runJourney} from '@maxoperf/miniperf';

async function fixture(t,steps,chrome=false){
  const dir=await mkdtemp(join(tmpdir(),'script-vars-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'project.yaml');
  await writeFile(file,stringify({
    variables:{name:'Pat',privateValue:'never sent',note:'"; throw Error("not code"); //'},
    ...(chrome && {browser:{name:'chrome',executablePath:process.env.MINIPERF_TEST_CHROME}}),
    scenarios:{checkout:{steps}}
  }));
  const run=trustTools=>runJourney(file,{signal:AbortSignal.timeout(20000),trustTools,directory:join(dir,'results')});
  run.results=join(dir,'results');
  run.compile=trustTools=>compileJourney(file,{signal:AbortSignal.timeout(20000),trustTools,live:true});
  return run;
}

test('page scripts require trust and validate variable access before launch',async t=>{
  const run=await fixture(t,[{scriptEval:{code:'vars.name="x"',vars:{write:['name']}}}]);
  await assert.rejects(run(false),/trust-tools/);
  await assert.rejects(run.compile(false),/trust-tools/);
  for(const vars of [{read:['secret']},{write:['__proto__']},{reset:['user.id']},{reads:['name']},{read:'name'}]){
    const invalid=await fixture(t,[{assertEval:{expression:'true',vars}}]);
    await assert.rejects(invalid(true),/script variable/i);
  }
});

const live={skip:!process.env.MINIPERF_TEST_CHROME,timeout:30000};
// Bug: "Check that there are 2 reviews" compiled without review, and its run then asked for --trust-tools.
// Fix: a script that is exactly one of MiniPerf's own templates needs no trust. Any other text of it still does.
test('a script that MiniPerf wrote from its own template runs without trust, a changed one does not',{timeout:60000},async t=>{
  const own=[{assertEval:{expression:'document.querySelectorAll("p").length === 2'}},{assertEval:{expression:'location.href.startsWith("http://127.0.0.1:")'}},{scriptEval:{code:'window.scrollTo(0, 0);',vars:{}}}];
  const server=createServer((request,response)=>response.setHeader('content-type','text/html').end('<title>Shop</title><p>a</p><p>b</p>')).listen(0,'127.0.0.1');
  await new Promise(done=>server.once('listening',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const page={go:'http://127.0.0.1:'+server.address().port+'/'};
  assert.equal((await (await fixture(t,[page,...own]))(false)).completed,1);
  for(const step of [
    {assertEval:{expression:'document.querySelectorAll("p").length === 2 || fetch("/x")'}},
    {assertEval:{expression:'document.querySelectorAll("p").length === 2',vars:{read:['name']}}},
    {scriptEval:{code:'window.scrollTo(0, 0); alert(1)'}},
    // The value of a variable would become code: 'p"),alert(1),document.querySelector("p'.
    {scriptEval:{code:'document.querySelector("${name}").scrollIntoView({block: "center"});'}},
    {scriptEval:{code:'document.querySelector("$${name}").scrollIntoView({block: "center"});'}},
    {assertEval:{expression:'document.querySelector("${name}").innerText.trim().startsWith("a")'}},
    {scriptEval:{code:'window.scrollTo(0, 0);',vars:{write:['name']}}}])
    await assert.rejects((await fixture(t,[page,step]))(false),/trust-tools/,JSON.stringify(step));
});

// feature: stepActions/scriptEval stepActions/storeEval
test('page script reads, changes, stores and resets named values with literal JavaScript',live,async t=>{
  const run=await fixture(t,[
    {'script-eval':{vars:{read:['name','note'],write:['name','cart']},
      code:'if ("privateValue" in vars) throw Error(); vars.cart = {qty: 2}; vars.name = `Hello ${vars.name}`; document.title=vars.note;'}},
    {'store-eval':{expression:'vars.name + " " + JSON.parse(vars.cart).qty;',vars:{read:['name','cart']}},save:'summary'},
    {'assert-eval':{expression:'vars.summary === "Hello Pat 2" && document.title === vars.note',vars:{read:['summary','note']}}},
    {scriptEval:{code:'vars.reset("name"); delete vars.cart;',vars:{reset:['name'],write:['cart']}}},
    {assertEval:{expression:'vars.name === "Pat" && !("cart" in vars)',vars:{read:['name','cart']}}},
  ],true);
  await run.compile(true);
  assert.equal((await run(true)).completed,1);
});

test('a page script cannot write outside its declared names',live,async t=>{
  const run=await fixture(t,[{scriptEval:{code:'vars.other="wrong"',vars:{write:['name']}}}],true);
  await assert.rejects(run(true),/script|failed/i);
});

test('a script that reads an unknown or unlisted variable names it, in the error and in the results',live,async t=>{
  const {readdir,readFile}=await import('node:fs/promises');
  for(const [step,text] of [
    [{scriptEval:{code:'return vars.x',vars:{read:['x']}}},'unknown variable: x'],
    [{assertEval:{expression:'vars.typo === vars.name',vars:{read:['name']}}},'unknown variable: typo'],
    [{storeEval:{expression:'vars.privateValue',vars:{read:['name']}},save:'a'},'vars.read does not list privateValue'],
    // A name that the script puts together at run time is not repeated: it could hold text of the page.
    [{scriptEval:{code:'return vars["pag"+"eText"]',vars:{}}},'the script reads a variable that has no value or is not in vars.read'],
  ]){
    const run=await fixture(t,[step],true);
    await assert.rejects(run(true),error=>error.message.endsWith(': '+text)&&!error.message.includes('never sent')||assert.fail(error.message));
    const files=(await readdir(run.results,{recursive:true})).filter(name=>/json/.test(name));
    const results=(await Promise.all(files.map(name=>readFile(join(run.results,name),'utf8').catch(()=>'')))).join('\n');
    assert.match(results,new RegExp('"responseMessage":"'+text+'"','i'));
  }
});

test('frozen inspection requires browser action permission without running page scripts',async()=>{
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const plan=await inspectFrozenPlan('examples/api/journey/page-script.yaml',AbortSignal.timeout(10000));
  assert.deepEqual(plan.permissions,['browser-actions']);
});
