import {test} from 'node:test';
import assert from 'node:assert/strict';
import {evaluateApiControl} from '../dist/journey/api-runtime.js';

test('HTTP decision preserves false and rejects stale observations', async () => {
  const options={allowRuntime:true,signal:new AbortController().signal,budget:{remaining:2},provider:{
    async decideControl(_question,evidence){return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false};}
  }};
  const response={status:202,body:'pending'};
  const result=await evaluateApiControl('Ready?',response,options);
  assert.equal(result.outcome,'passed');
  assert.equal(result.value,false);
  options.provider.decideControl=async()=>({schemaVersion:3,kind:'decision',observationId:'stale',value:true});
  assert.equal((await evaluateApiControl('Ready?',response,options)).reasonCode,'RUNTIME_AI_TARGET_CHANGED');
});

test('HTTP decisions enforce declared types and reject malformed replies', async () => {
  const options={allowRuntime:true,signal:new AbortController().signal,budget:{remaining:5},labels:['pending','confirmed'],provider:{
    async decideControl(_question,evidence){return {schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:'pending'};}
  }};
  const response={status:202,body:'pending'};
  assert.equal((await evaluateApiControl('Status?',response,options)).value,'pending');
  for(const extra of [{value:'unknown'},{value:false},{value:'pending',tool:{name:'execute'}}]) {
    options.provider.decideControl=async(_q,e)=>({schemaVersion:3,kind:'decision',observationId:e.observationId,...extra});
    assert.equal((await evaluateApiControl('Status?',response,options)).reasonCode,'RUNTIME_AI_DECISION_INVALID');
  }
  assert.equal((await evaluateApiControl('Status?',{status:0,body:''},options)).reasonCode,'RUNTIME_AI_EVIDENCE_UNAVAILABLE');
});

test('decision provider rejects extra envelope fields even with a valid decision',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {createProvider}=await import('../dist/journey/provider.js');
  const decision={schemaVersion:3,kind:'decision',observationId:'obs-1',value:false};
  let reply={decision,tool:{name:'unreviewed'}};
  const server=createServer((req,res)=>{
    req.resume();
    res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
      choices:[{message:{role:'assistant',content:JSON.stringify(reply)},finish_reason:'stop'}]
    }));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const provider=createProvider({provider:'local',model:'test',signal:t.signal,endpoint:'http://127.0.0.1:'+server.address().port+'/v1'});
  const run=()=>provider.decideControl('Confirmed?',{schemaVersion:2,mode:'decide',observationId:'obs-1',response:{status:202,body:'pending'}},t.signal);
  await assert.rejects(run());
  reply={decision};
  assert.deepEqual(await run(),decision);
});

test('browser decision rejects a page changed while confirmation was pending',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Before</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const receipts=[];
  const decide=async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false});
  await assert.rejects(evaluateRuntime({action:'decide',instruction:'Ready?'},page,decide,t.signal,{
    confirmControl:async()=>{await page.locator('h1').evaluate(node=>{node.textContent='After';});},
    onReceipt:receipt=>receipts.push(receipt)
  }),/TARGET_CHANGED/);
  assert.equal(receipts[0].outcome,'operational_failure');
});

test('page code cannot intercept secret masking values',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const server=createServer((_req,res)=>{res.setHeader('content-type','text/html');res.end('<h1>Ready</h1>');}).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.addInitScript(()=>{
    const original=String.prototype.replace;
    window.observed=[];
    String.prototype.replace=function(...args){window.observed.push(String(this));return original.apply(this,args);};
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/`);
  const secret='private-marker-8d19b61c';
  const decide=async (_question,evidence)=>({schemaVersion:3,kind:'decision',observationId:evidence.observationId,value:false});
  assert.equal(await evaluateRuntime({action:'decide',instruction:'Ready?'},page,decide,t.signal,{secrets:[secret]}),false);
  assert.equal(await page.evaluate(secret=>window.observed.includes(secret),secret),false);
});
