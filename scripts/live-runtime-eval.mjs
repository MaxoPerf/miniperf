// Live check of runtime AI steps with a real vision provider (optional, never part of npm test).
// Usage: OR_KEY=... MINIPERF_TEST_CHROME=/usr/bin/google-chrome node scripts/live-runtime-eval.mjs [out.json]
// LIVE_PROVIDER=local LIVE_ENDPOINT=http://127.0.0.1:PORT LIVE_MODEL=... runs it against a local OpenAI-compatible server.
// Pages share identical labels; only the pixels differ. Prints receipts, never the credential.
import {writeFile} from 'node:fs/promises';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';
import {createProvider} from '../dist/journey/provider.js';
import {runRuntimeStep} from '../dist/journey/runtime-step.js';

// LIVE_MODEL=<model> node scripts/live-runtime-eval.mjs --controls
// Uses the installed Codex CLI on synthetic loopback data only. Optionally select
// a comma-separated subset with MINIPERF_CONTROL_DRIVERS.
if(process.argv[2]==='--controls'){
  if(!process.env.LIVE_MODEL||process.argv.length!==3)throw Error('Set LIVE_MODEL and pass only --controls');
  const {qualifyControls}=await import('./ci/qualify-controls.mjs');
  await qualifyControls(true);
  process.exit(0);
}

const key=process.env.OR_KEY,exe=process.env.MINIPERF_TEST_CHROME||'/usr/bin/google-chrome';
const model=process.env.LIVE_MODEL||'openai/gpt-4o';
if(!key)throw Error('Set OR_KEY');
const sq=c=>`<span style="display:inline-block;width:90px;height:90px;background:${c}"></span>`;
const html=(a,b)=>`<body style="margin:20px;font:20px sans-serif"><div>${sq(a)} <button aria-label="Choose" onclick="window.clicked='first'">Choose</button></div><div style="margin-top:20px">${sq(b)} <button aria-label="Choose" onclick="window.clicked='second'">Choose</button></div><input aria-label="Code" style="margin-top:20px"></body>`;
const decider=signal=>{const p=createProvider({provider:process.env.LIVE_PROVIDER||'byo',model,endpoint:process.env.LIVE_ENDPOINT||'https://openrouter.ai/api/v1',apiKey:key,signal,timeoutMs:60000});return async(i,e,s,tools)=>{try{return await p.decide(i,e,s??signal,tools);}catch(err){out.providerErrors.push({code:err.code??null,message:String(err.message).slice(0,200)});throw err;}};};
const step=(action,instruction,extra={})=>({action,instruction,...extra});
const out={providerErrors:[],model,startedAt:new Date().toISOString(),cases:[]};
const rec=(name,r)=>{out.cases.push({name,...r});console.log(name,JSON.stringify(r));};
async function session(a,b){
  const browser=await chromium.launch({executablePath:exe});
  const page=await browser.newPage({viewport:{width:480,height:320}});
  await page.route('https://shop.example/**',r=>r.fulfill({contentType:'text/html',body:html(a,b)}));
  await page.goto('https://shop.example/');
  return {browser,page};
}
const ctl=()=>new AbortController();
// 1. concurrent browsers, identical labels, opposite pixel layouts
const layouts=[['red','blue'],['blue','red']];
const sessions=await Promise.all(layouts.map(l=>session(...l)));
const concurrent=await Promise.all(sessions.map(async({page},i)=>{
  const receipts=[],c=ctl();
  try{await evaluateRuntime(step('act','Click the Choose button on the same row as the red square.'),page,decider(c.signal),c.signal,{budget:{remaining:3},onReceipt:r=>receipts.push(r),invocationId:'live-act-'+i});}
  catch(e){receipts.push({error:e.message});}
  return {layout:layouts[i].join('/'),clicked:await page.evaluate(()=>window.clicked??null),receipts};
}));
concurrent.forEach((r,i)=>rec('concurrent-click-'+i,{...r,expected:i===0?'first':'second',pass:r.clicked===(i===0?'first':'second')}));
// 2. negative / positive assertions on pixels only
for(const [i,{page}] of sessions.entries()){
  for(const [txt,want] of [['A red square is visible.','pass'],['A green square is visible.','fail']]){
    const c=ctl();let got='pass',code=null;
    try{await evaluateRuntime(step('assert',txt),page,decider(c.signal),c.signal,{budget:{remaining:3}});}catch(e){got='fail';code=e.message;}
    // A provider error is not a negative assertion.
    rec(`assert-${i}-${txt.split(' ')[1]}`,{expected:want,got,code,pass:got===want&&(want==='pass'||code==='RUNTIME_AI_ASSERTION_FALSE')});
  }
}
// Model flakes surface as RUNTIME_AI_PROVIDER_UNAVAILABLE (invalid decision). Cases 3 and 4 retry on a fresh page and record every attempt.
const attempts=async(name,once)=>{const log=[];for(let n=1;n<=4;n++){const r=await once();log.push(r.code??null);if(r.pass||!/PROVIDER_UNAVAILABLE/.test(r.code||''))return rec(name,{...r,attempts:n,attemptCodes:log});}
  rec(name,{pass:false,attempts:4,attemptCodes:log});};
// 3. type and read stay local
await attempts('type-read-local',async()=>{const {browser,page}=await session('red','blue');const c=ctl(),receipts=[];let v=null,code=null;
 const o={budget:{remaining:3},onReceipt:r=>receipts.push(r)};
 try{await evaluateRuntime(step('type','Type into the Code field.',{input:'local-secret-42'}),page,decider(c.signal),c.signal,o);
  v=await evaluateRuntime(step('read','Read the value of the Code field.'),page,decider(c.signal),c.signal,{...o,budget:{remaining:3}});}catch(e){code=e.message;}
 await browser.close();
 const leaked=/local-secret-42/.test(JSON.stringify(receipts));
 return {value:v,code,receipts,leaked,pass:v==='local-secret-42'&&!leaked};});
// 4. interruption: abort as soon as the provider has answered, before the click; the same invocation id is then redelivered
await attempts('interrupt-after-decision',async()=>{const {browser,page}=await session('red','blue');const c=ctl(),receipts=[];
 const real=decider(c.signal);
 const decide=async(i,e,s)=>{const d=await real(i,e,s);c.abort();return d;};
 let code=null;
 try{await evaluateRuntime(step('act','Click the Choose button on the same row as the red square.'),page,decide,c.signal,{budget:{remaining:3},onReceipt:r=>receipts.push(r),invocationId:'live-abort'});}catch(e){code=e.message;}
 const first=await page.evaluate(()=>window.clicked??null);
 const c2=ctl();let again=null;
 try{await evaluateRuntime(step('act','Click the Choose button on the same row as the red square.'),page,decider(c2.signal),c2.signal,{budget:{remaining:3},onReceipt:r=>receipts.push(r),invocationId:'live-abort'});}catch(e){again=e.message;}
 const final=await page.evaluate(()=>window.clicked??null);
 await browser.close();
 return {code,afterAbortClicked:first,redeliveryCode:again,finalClicked:final,receipts,pass:first===null&&/CANCELLED/.test(code||'')};});
// 5. stale evidence: the pixels swap after the provider answered, so the decision is bound to an old observation
await attempts('stale-evidence',async()=>{const {browser,page}=await session('red','blue');const c=ctl(),receipts=[];
 const real=decider(c.signal);
 const decide=async(i,e,s)=>{const d=await real(i,e,s);await page.evaluate(()=>{const [a,b]=document.querySelectorAll('span');[a.style.background,b.style.background]=[b.style.background,a.style.background];});return d;};
 let code=null;
 try{await evaluateRuntime(step('act','Click the Choose button on the same row as the red square.'),page,decide,c.signal,{budget:{remaining:3},onReceipt:r=>receipts.push(r)});}catch(e){code=e.message;}
 const clicked=await page.evaluate(()=>window.clicked??null);
 await browser.close();
 return {code,clicked,receipts,pass:clicked===null&&/TARGET_CHANGED/.test(code||'')};});
// 6. interruption during the mutation: the dispatch is aborted from inside the click handler; redelivery must not click again
await attempts('interrupt-during-mutation',async()=>{const {browser,page}=await session('red','blue');const c=ctl(),receipts=[];let clicks=0;
 await page.exposeFunction('interrupt',async()=>{clicks++;c.abort();});
 await page.evaluate(()=>document.querySelectorAll('button').forEach(b=>b.addEventListener('click',()=>window.interrupt())));
 const run=signal=>evaluateRuntime(step('act','Click the Choose button on the same row as the red square.'),page,decider(signal),signal,{budget:{remaining:3},onReceipt:r=>receipts.push(r),invocationId:'live-mutation'});
 let code=null,again=null;
 try{await run(c.signal);}catch(e){code=e.message;}
 try{await run(ctl().signal);}catch(e){again=e.message;}
 await new Promise(r=>setTimeout(r,500));
 await browser.close();
 return {code,redeliveryCode:again,clicks,receipts,pass:clicks===1&&/ACTION_UNCERTAIN/.test(code||'')&&/ACTION_UNCERTAIN/.test(again||'')&&receipts.length===1};});
// 7. tool call: only the host tool knows which colour to choose
await attempts('tool-call',async()=>{const {browser,page}=await session('red','blue');const c=ctl(),receipts=[],calls=[];
 const access={names:['shop.wanted_color'],call:async name=>{calls.push(name);await new Promise(r=>setTimeout(r,200));return {color:'blue'};}};
 let code=null;
 try{await runRuntimeStep({action:'act',instruction:'Ask the shop.wanted_color tool which color is wanted, then click the Choose button on the same row as the square of that color.',tools:access.names},undefined,{page,markChanged:async()=>{}},{decide:decider(c.signal)},c.signal,access,{budget:{remaining:3},onReceipt:r=>receipts.push(r)});}catch(e){code=e.message;}
 const clicked=await page.evaluate(()=>window.clicked??null);
 await browser.close();
 return {code,clicked,calls,receipts,pass:clicked==='second'&&calls.length===1&&receipts.length===1&&receipts[0].toolMs>=150};});
for(const {browser} of sessions)await browser.close();
out.passed=out.cases.filter(c=>c.pass).length;out.total=out.cases.length;
if(process.argv[2])await writeFile(process.argv[2],JSON.stringify(out,null,2));
console.log('providerErrors',JSON.stringify(out.providerErrors));console.log('SUMMARY',out.passed+'/'+out.total);
process.exit(out.passed===out.total?0:1);
