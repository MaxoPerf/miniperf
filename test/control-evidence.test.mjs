// tier: integration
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

test('private labels fail before a provider reservation, and labels remain bound to the reviewed choices',async t=>{
  const labels=['pending','confirmed'];
  const options={allowRuntime:true,signal:t.signal,budget:{remaining:1},labels,secrets:['confirmed'],provider:{
    async decideControl(_q,e){
      e.labels.push('new');
      return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:'new'};
    },
  }};
  const run=()=>evaluateApiControl('Which state?',{status:200,body:'pending'},options);
  assert.equal((await run()).reasonCode,'RUNTIME_AI_EVIDENCE_UNAVAILABLE');
  assert.equal(options.budget.remaining,1);
  options.secrets=[];
  assert.equal((await run()).reasonCode,'RUNTIME_AI_DECISION_INVALID');
  assert.deepEqual(labels,['pending','confirmed']);
});

test('private response fields and headers mask values echoed elsewhere',async t=>{
  const body={echo:'sample-value',session:'sample-value',contact:{phone:['sample-phone']},other:'sample-phone',headerEcho:'sample-key'};
  const result=await evaluateApiControl('Ready?',{status:200,body:JSON.stringify(body),headers:{'X-Access-Key':'sample-key'}},{
    allowRuntime:true,signal:t.signal,budget:{remaining:1},provider:{async decideControl(_q,e){
      assert.deepEqual(JSON.parse(e.response.body),{echo:'[REDACTED]',contact:{},other:'[REDACTED]',headerEcho:'[REDACTED]'});
      return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};
    }},
  });
  assert.equal(result.outcome,'passed');
});

test('empty JSON HEAD gives status evidence while an empty JSON GET fails',async t=>{
  const {createServer}=await import('node:http');
  const {once}=await import('node:events');
  const {mkdtemp,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');
  const {join}=await import('node:path');
  const {runJourney}=await import('@maxoperf/miniperf');
  const server=createServer((_req,res)=>res.writeHead(200,{'content-type':'application/json'}).end()).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>new Promise(resolve=>server.close(resolve)));
  const dir=await mkdtemp(join(tmpdir(),'head-control-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls=[];
  for(const method of ['HEAD','GET']){
    const file=join(dir,method+'.json');
    const steps=[{id:'status',request:{method,url:'http://127.0.0.1:'+server.address().port+'/status',status:200}},
      {if:{ai:'Did the check succeed?'},then:[]}];
    await writeFile(file,JSON.stringify({version:1,execution:[{scenario:'probe',executor:'http'}],scenarios:{probe:{steps}}}));
    const run=runJourney(file,{directory:join(dir,method),allowGenerated:true,signal:t.signal,runtimeProvider:{
      async decideControl(_q,e){calls.push(e.response);return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};}
    }});
    if(method==='HEAD')await run;
    else await assert.rejects(run);
  }
  assert.deepEqual(calls,[{status:200,body:''}]);
});

test('ordinary secret text casts no displaced shadow in the provider image',async t=>{
  const {chromium}=await import('playwright-core');
  const {PNG}=await import('pngjs');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:500,height:300}});
  await page.route('http://shop.test/',route=>route.fulfill({contentType:'text/html',
    body:'<p style="font:24px serif;text-shadow:0 110px red">private-marker</p><p>Ready</p>'}));
  await page.goto('http://shop.test/');
  function redPixels(bytes){
    const img=PNG.sync.read(bytes);
    let count=0;
    for(let i=0;i<img.data.length;i+=4)if(img.data[i]>180&&img.data[i+1]<80&&img.data[i+2]<80)count++;
    return count;
  }
  assert.ok(redPixels(await page.screenshot())>0);
  let image;
  await evaluateRuntime({action:'decide',instruction:'Ready?'},page,async (_q,e)=>{
    image=Buffer.from(e.pngBase64,'base64');
    return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:true};
  },t.signal,{secrets:['private-marker']});
  assert.equal(redPixels(image),0);
  await page.locator('p').first().evaluate(el=>el.id='private');
  await page.addStyleTag({content:'#private{opacity:1!important}'});
  let calls=0;
  await assert.rejects(evaluateRuntime({action:'decide',instruction:'Ready?'},page,async()=>{calls++;},
    t.signal,{secrets:['private-marker']}),/EVIDENCE_UNAVAILABLE/);
  assert.equal(calls,0);
});

test('browser switch validates the reviewed choices before dispatch and after an SDK reply',async t=>{
  const {chromium}=await import('playwright-core');
  const {evaluateRuntime}=await import('../dist/journey/runtime.js');
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME,headless:true});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('http://shop.test/',route=>route.fulfill({contentType:'text/html',body:'<p>Ready</p>'}));
  await page.goto('http://shop.test/');
  const labels=['ready','pending'],budget={remaining:1};
  const run=secrets=>evaluateRuntime({action:'decide',instruction:'Which state?'},page,async (_q,e)=>{
    labels.push('new');
    e.labels.push('new');
    return {schemaVersion:3,kind:'decision',observationId:e.observationId,value:'new'};
  },t.signal,{labels,budget,secrets});
  await assert.rejects(run(['pending']),/EVIDENCE_UNAVAILABLE/);
  assert.equal(budget.remaining,1);
  await assert.rejects(run([]),/DECISION_INVALID/);
  assert.equal(budget.remaining,0);
});

test('SDK control rejects malformed choices before inference',async t=>{
  const budget={remaining:1};
  for(const labels of ['ready',[],['ready','ready'],['ready',2]]){
    const result=await evaluateApiControl('Which state?',{status:200,body:'pending'},{
      signal:t.signal,allowRuntime:true,budget,labels,provider:{decideControl(){assert.fail('provider called');}},
    });
    assert.equal(result.reasonCode,'RUNTIME_AI_EVIDENCE_UNAVAILABLE');
    assert.equal(budget.remaining,1);
  }
});

// A compiled check read the copy that is masked for models, so any web address in a response stopped the run.
test('a compiled check reads a response that a model would see masked',async t=>{
  const {compiledApiAssertion}=await import('../dist/journey/api-runtime.js');
  const body=JSON.stringify({items:[{category:'Clothing',imageUrl:'https://images.example/cap?w=400'}]});
  const rule=(test,domain='http')=>({version:1,domain,cases:[{test,value:true}]});
  const decide=(predicate,response={status:200,body})=>evaluateApiControl('Is it clothing?',response,
    {signal:t.signal,allowRuntime:true,budget:{remaining:0},predicate});
  for(const [check,expected] of [
    [{kind:'text',contains:'Clothing'},true],
    [{kind:'text',contains:'Toys'},false],
    [{kind:'json',path:'$.items[0].imageUrl',equals:'https://images.example/cap?w=400'},true],
  ]){
    assert.equal(compiledApiAssertion(rule(check),'Is it clothing?',{status:200,body},[]).outcome,expected?'passed':'assertion_failed');
    const {outcome,value,decisions}=await decide(rule(check));
    assert.deepEqual([outcome,value,decisions],['passed',expected,0]);
  }
  // A driver that already masked the response cannot support a local answer.
  assert.equal((await decide(rule({kind:'text',contains:'Clothing'}),{status:200,body,redacted:true})).reasonCode,'RUNTIME_AI_EVIDENCE_UNAVAILABLE');
});
