import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';

// Policy, heal event, receipt and inspect output composed against a real browser. No provider is configured:
// the narrow_llm and full_agent rungs are not wired into the run, so these cases prove the deterministic
// rungs, the ai_fallback and frozen short-circuits and the assert step never carrying a heal.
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
