// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateApiControl} from '../dist/journey/api-runtime.js';

test('compiled control evaluates each fresh response without provider or budget',async()=>{
  const predicate={version:1,domain:'http',cases:[{test:{kind:'json',path:'$.status',equals:'confirmed'},value:true}]};
  const budget={remaining:0};
  const options={predicate,budget,signal:new AbortController().signal,allowRuntime:false,provider:{decideApi(){throw Error('unexpected inference')},decideControl(){throw Error('unexpected inference')}}};
  const run=body=>evaluateApiControl('Is it confirmed?',{status:200,body,headers:{'content-type':'application/json'}},options);
  for(const [body,value] of [['{"status":"confirmed"}',true],['{"status":"pending"}',false]]){
    const result=await run(body); assert.equal(result.outcome,'passed');assert.equal(result.value,value);assert.equal(result.decisions,0);assert.equal(result.aiMs,0);
  }
  assert.equal((await run('{}')).outcome,'operational_failure');
  assert.equal(budget.remaining,0);
});

test('browser predicates use fresh complete evidence and reject an incomplete snapshot',async t=>{
  const {createServer}=await import('node:http');
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const server=createServer((req,res)=>res.end(req.url==='/yes'?'<button>Ready</button>':req.url==='/no'?'<button>Other</button>':'<button style="display:none">Ready</button>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome',headless:true});t.after(()=>browser.close());
  const page=await browser.newPage();
  const predicate={version:1,domain:'browser',cases:[{test:{kind:'element',role:'button',name:'Ready'},value:true}]};
  const receipts=[];const budget={remaining:0};
  const run=()=>evaluateRuntime({action:'decide',instruction:'Ready?'},page,()=>{throw Error('unexpected inference')},new AbortController().signal,{predicate,budget,onReceipt:r=>receipts.push(r)});
  const origin='http://127.0.0.1:'+server.address().port;
  await page.goto(origin+'/yes');assert.equal(await run(),true);
  await page.goto(origin+'/no');assert.equal(await run(),false);
  await page.goto(origin+'/hidden');await assert.rejects(run(),/EVIDENCE_UNAVAILABLE/);
  assert.ok(receipts.every(r=>r.decisions===0&&r.aiMs===0));assert.equal(budget.remaining,0);
});
