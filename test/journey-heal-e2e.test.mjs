// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {run as runProvider,opts as providerOpts,pinnedStep} from './helpers-heal-run.mjs';

// Policy, heal event, receipt and inspect output composed against a real browser. CLI cases prove the
// deterministic rung and frozen exhaustion; the provider cases at the bottom prove rungs 3-4 and the short-circuits.
const fixtures=resolve('test/fixtures/heal-e2e-project');
const cli=resolve('dist/cli.js');
const miniperf=(args,env={})=>new Promise(done=>execFile(process.execPath,[cli,...args],{env:{...process.env,...env},timeout:90000},
  (error,stdout,stderr)=>done({code:error?error.code??1:0,text:stdout+stderr})));
const page=renamed=>`<body><button class="buy" ${renamed?'':'id="checkout" '}onclick="document.body.insertAdjacentHTML('beforeend','<p id=confirmation>Order placed</p>')">Buy</button></body>`;
const executablePath=process.env.MINIPERF_TEST_CHROME;

async function run(file,renamed,extra=[]){
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end(page(renamed)));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  const origin=`http://127.0.0.1:${server.address().port}`;
  const output=await mkdtemp(join(tmpdir(),'mp-heal-e2e-'));
  const browser=await chromium.launchServer({executablePath});
  try{
    const result=await miniperf(['run',join(fixtures,file),'--env','SITE','--browser-endpoint','BROWSER','--plain','--output',output,...extra],{SITE:origin,BROWSER:browser.wsEndpoint()});
    const log=(await readdir(output,{recursive:true})).find(f=>f.endsWith('.ai.ldjson'));
    const rows=log?(await readFile(join(output,log),'utf8')).trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
    const inspect=await miniperf(['inspect','heal',output,'--json']);
    return {...result,rows,inspect,output};
  }finally{await browser.close();server.closeAllConnections();server.close();await rm(output,{recursive:true,force:true});}
}
const opts={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:150000};

// feature: aiKeys/heal
test('healthy app: no heal event and the assert step never carries heal',opts,async()=>{
  const r=await run('project.yaml',false);
  assert.equal(r.code,0,r.text);
  assert.deepEqual(r.rows.filter(row=>row.heal),[]);
});

test('renamed element: the second locator heals, receipt and inspect heal agree, assert has no heal',opts,async()=>{
  const r=await run('project.yaml',true);
  assert.equal(r.code,0,r.text);
  const healed=r.rows.filter(row=>row.heal);
  assert.equal(healed.length,1);
  assert.equal(healed[0].step,'Click checkout');
  assert.equal(healed[0].heal.axis,'deterministic');
  assert.deepEqual(healed[0].heal.from,{css:'#checkout'});
  assert.deepEqual(healed[0].heal.to,{css:'button.buy'});
  assert.ok(!r.rows.some(row=>row.step==='Order confirmation is visible'&&row.heal));
  assert.deepEqual(JSON.parse(r.inspect.text).map(e=>({from:e.from,to:e.to,axis:e.axis,attempt:e.attempt,confidence:e.confidence,reason:e.reason,detectedAt:e.detectedAt})),[healed[0].heal]);
});

test('index.md policy example resolves: ai_fallback false, heal limits, assert heal forbidden',async()=>{
  const r=await miniperf(['inspect','policy',join(fixtures,'no-fallback.yaml'),'--json']);
  assert.equal(r.code,0,r.text);
  const [click,check]=JSON.parse(r.text);
  assert.deepEqual([click.mode,click.aiFallback,click.heal],['auto',false,{maxAttempts:1,confidence:0.9,reviewDiff:true}]);
  assert.deepEqual([check.mode,check.heal],['runtime','forbidden']);
});

test('renamed element under --frozen fails with no heal event',opts,async()=>{
  const r=await run('single-locator.yaml',true,['--frozen']);
  assert.notEqual(r.code,0,r.text);
  assert.match(r.text,/Errors|failed/i);
  assert.deepEqual(r.rows.filter(row=>row.heal),[]);
});

// Rung 3 and the policy short-circuits, through a scripted decision provider standing in for narrow_llm.
// Needs no vendor key; the live paid-provider run stays DEFERRED (external credential).
test('broken locator heals via the provider; receipt and inspect heal agree',providerOpts,async t=>{
  const r=await runProvider(t,{});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,1);
  const heals=r.rows.filter(row=>row.heal);
  assert.equal(heals.length,1);
  assert.equal(heals[0].heal.axis,'ai');
  assert.ok(!r.rows.some(row=>row.step==='Order confirmation is visible'&&row.heal));
  const inspect=await miniperf(['inspect','heal',r.directory,'--json']);
  assert.equal(inspect.code,0,inspect.text);
  assert.deepEqual(JSON.parse(inspect.text).map(e=>e.axis),['ai']);
});

test('broken locator with ai_fallback false or heal forbidden fails fast with zero provider calls',providerOpts,async t=>{
  for(const extra of [{ai_fallback:false},{heal:'forbidden'}]){
    const r=await runProvider(t,{scenario:{steps:[pinnedStep(extra,true)]}});
    assert.equal(r.ok,false);
    assert.match(String(r.error),/ai_fallback forbidden|heal forbidden/);
    assert.equal(r.calls.length,0);
    assert.equal(r.rows.filter(row=>row.heal).length,0);
  }
});

test('broken locator under frozen mode fails before any provider call',providerOpts,async t=>{
  const r=await runProvider(t,{scenario:{ai:{mode:'frozen'}}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/\(frozen\)/);
  assert.equal(r.calls.length,0);
});
