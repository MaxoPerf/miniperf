// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolveFlows} from '../dist/journey/flows.js';
import {evaluateRuntime} from '../dist/journey/runtime.js';
import {chromium} from 'playwright-core';
import {inferVersion,validate} from '../dist/schemas/index.js';
import {compileJourney} from '@maxoperf/miniperf';
import {createServer} from 'node:http';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';

test('runtime sequences lower in order with separate identities and local input',()=>{
  const {steps,resolution}=resolveFlows([{id:'checkout',ai:{mode:'runtime',instruction:'Complete checkout',action:['click','type','assert-text'],input:'Ada'}}],process.cwd());
  assert.deepEqual(steps.map(step=>[step.id,step.ai.action,step.ai.runtimeOperation,step.ai.input]),[
    ['checkout-1','act','click',undefined],['checkout-2','type','type','Ada'],['checkout-3','assert','assertText',undefined]
  ]);
  assert.deepEqual(resolution.map(row=>row.id),['checkout-1','checkout-2','checkout-3']);
});

test('runtime sequences reject ambiguous effects and forged metadata',()=>{
  const make=ai=>()=>resolveFlows([{ai:{mode:'runtime',instruction:'Complete checkout',...ai}}],process.cwd());
  for(const ai of [{action:['click','go']},{action:['type']},{action:['click'],input:'Ada'},
    {action:['type','type'],input:'Ada'},{action:['click'],tools:['reserve']},
    {action:'act',runtimeOperation:'click'}]) assert.throws(make(ai));
});

test('a live sequence cannot duplicate source hooks or combine form and script effects',()=>{
  const ai={mode:'runtime',instruction:'Complete checkout',action:['click']};
  for(const key of ['formInputs','data','compiled','allow','tools'])
    assert.throws(()=>resolveFlows([{ai:{...ai,[key]:{}}}],process.cwd()),/action sequence/);
  for(const fields of [{hooks:{}},{save:'answer'},{id:''}])
    assert.throws(()=>resolveFlows([{ai,...fields}],process.cwd()),/action sequence/);
  for(const action of [['scriptEval'],['request'],Array(41).fill('click')])
    assert.throws(()=>resolveFlows([{ai:{...ai,action}}],process.cwd()),/action sequence/);
});

test('navigation, key and wait arguments remain local and validated',()=>{
  const ai={mode:'runtime',instruction:'Open the form and wait',action:[{go:{url:'https://example.com/form'}},{press:{key:'Enter'}},{wait:{timeout:'2s'}}]};
  const {steps}=resolveFlows([{id:'form',ai}],process.cwd());
  assert.deepEqual(steps.map(step=>[step.ai.action,step.ai.runtimeOperation,step.ai.runtimeArguments]),[
    ['act','go',{url:'https://example.com/form'}],['act','press',{key:'Enter'}],['act','wait',{timeout:'2s'}]
  ]);
  for(const entry of [{go:{url:'https://u:p@example.com'}},{go:{url:'javascript:alert(1)'}},{press:{key:''}},{wait:{timeout:'0s'}},{wait:{timeout:'2s',other:true}}])
    assert.throws(()=>resolveFlows([{ai:{...ai,action:[entry]}}],process.cwd()));
});

test('runtime form inputs lower to scoped local operations',()=>{
  const ai={mode:'runtime',instruction:'Fill the form',action:'type',formInputs:{'#name':'Alice','#city':'Paris'}};
  const {steps}=resolveFlows([{id:'form',ai}],process.cwd());
  assert.deepEqual(steps.map(s=>s.ai.runtimeArguments),[{css:'#name'},{css:'#city'}]);
  assert.throws(()=>resolveFlows([{directives:['Use Alice'],ai}],process.cwd()));
  for(const formInputs of [{'input':'Alice'},{'#name':'abc'},{'#Alice':'Alice'}])
    assert.throws(()=>resolveFlows([{ai:{...ai,formInputs}}],process.cwd()));
});

test('runtime forms require the new project reader',()=>{
  const project={scenarios:{shop:{steps:[{ai:{mode:'runtime',instruction:'Fill the form',action:'type',formInputs:{'#name':'Alice','#city':'Paris'}}}]}}};
  assert.equal(inferVersion('journey-project',project),'1.33.0');
  assert.deepEqual(validate('journey-project','1.33.0',project),[]);
  assert.notDeepEqual(validate('journey-project','1.32.0',project),[]);
});

test('live compilation propagates form masks to browser evidence', {timeout:60000}, async t=>{
  const root=await mkdtemp(join(process.cwd(),'.runtime-form-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end('<input id="name" aria-label="Name"><input id="city" aria-label="City"><p>Alice Paris</p>'));
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>{server.closeAllConnections();server.close()});
  const file=join(root,'shop.yaml'), origin='http://127.0.0.1:'+server.address().port;
  await writeFile(file,stringify({browser:{executablePath:process.env.MINIPERF_TEST_CHROME || '/usr/bin/google-chrome'},scenarios:{shop:{steps:[{go:origin},{ai:{mode:'runtime',instruction:'Fill the form',action:'type',formInputs:{'#name':'Alice','#city':'Paris'}}}]}}}));
  const seen=[],receipts=[];
  await compileJourney(file,{live:true,evaluateRuntime:true,trustTools:true,signal:AbortSignal.timeout(45000),onRuntimeReceipt:r=>receipts.push(r),runtimeProvider:{async decide(prompt,e){
    seen.push({prompt,e});const name=seen.length===1?'Name':'City';
    return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:e.elements.find(x=>x.name===name).ref};
  }}});
  assert.equal(seen.length,2);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['typed','typed']);
  assert.doesNotMatch(JSON.stringify({seen,receipts}),/Alice|Paris/);
});

test('scoped form operations execute in Chrome and refuse a decoy', {timeout:30000}, async t=>{
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME || '/usr/bin/google-chrome'});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://form.example/**',route=>route.fulfill({contentType:'text/html',body:'<input id="name" aria-label="Name"><input id="city" aria-label="City"><input id="decoy" aria-label="Decoy"><p>Alice Paris</p>'}));
  await page.goto('https://form.example/');
  const {steps}=resolveFlows([{ai:{mode:'runtime',instruction:'Fill Alice and Paris',action:'type',formInputs:{'#name':'Alice','#city':'Paris'}}}],process.cwd());
  const receipts=[], observed=[];
  const opts={secrets:['Alice','Paris'],budget:{remaining:3},onReceipt:r=>receipts.push(r)};
  const choose=name=>async (instruction,e)=>{observed.push({instruction,e});return {schemaVersion:2,observationId:e.observationId,kind:'action',op:'click',targetRef:e.elements.find(x=>x.name===name).ref}};
  const signal=new AbortController().signal;
  await assert.rejects(evaluateRuntime(steps[0].ai,page,choose('Decoy'),signal,opts));
  await evaluateRuntime(steps[0].ai,page,choose('Name'),signal,opts);
  await evaluateRuntime(steps[1].ai,page,choose('City'),signal,opts);
  assert.equal(await page.locator('#name').inputValue(),'Alice');
  assert.equal(await page.locator('#city').inputValue(),'Paris');
  assert.equal(await page.locator('#decoy').inputValue(),'');
  assert.doesNotMatch(JSON.stringify({observed,receipts}),/Alice|Paris/);
});
