// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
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
  run.compile=trustTools=>compileJourney(file,{signal:AbortSignal.timeout(20000),trustTools,live:true});
  return run;
}

// feature: stepActions/assertEval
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
// feature: stepActions/storeEval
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

test('frozen inspection requires browser action permission without running page scripts',async()=>{
  const {inspectFrozenPlan}=await import('../dist/journey/api.js');
  const plan=await inspectFrozenPlan('examples/api/journey/page-script.yaml',AbortSignal.timeout(10000));
  assert.deepEqual(plan.permissions,['browser-actions']);
});
