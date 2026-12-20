import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readdir,readFile,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

// Heal rungs 3-4 and policy inheritance, driven through runJourney with a scripted provider and a real browser.
const executablePath=process.env.MINIPERF_TEST_CHROME;
const opts={skip:!executablePath&&'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:90000};
const page='<body><button onclick="document.body.insertAdjacentHTML(\'beforeend\',\'<p id=confirmation>Order placed</p>\')">Buy</button></body>';

const pinnedStep=(extra,inside)=>({ai:{instruction:'Click checkout',action:'act',compiled:[{click:{locators:[{by:'css',value:'#gone'}]}}],...(inside&&extra)},...(!inside&&extra)});
export async function run(t,{scenario={},top={},provider='buy',flags={}}){
  const root=await mkdtemp(join(process.cwd(),'.heal-ai-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const server=createServer((_,res)=>res.writeHead(200,{'content-type':'text/html'}).end(page));
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  t.after(()=>{server.closeAllConnections();server.close();});
  const file=join(root,'shop.yaml');
  const steps=scenario.steps??[pinnedStep(),{assert:{css:'#confirmation',text:'Order placed'}}];
  await writeFile(file,stringify({...top,browser:{executablePath,timeout:'4s'},scenarios:{shop:{...scenario,steps:[{go:'http://127.0.0.1:'+server.address().port},...steps]}}}));
  const calls=[];
  let n=0;
  const runtimeProvider={supportsVision:true,async decide(instruction,evidence){
    calls.push(instruction);
    const ref=evidence.elements.find(e=>e.name==='Buy')?.ref;
    return provider==='uncertain'||(provider==='narrow-uncertain'&&++n===1)||!ref?{schemaVersion:2,observationId:evidence.observationId,kind:'action',op:'uncertain'}
      :{schemaVersion:2,observationId:evidence.observationId,kind:'action',op:'click',targetRef:ref};
  }};
  const directory=join(root,'out');
  const result=await runJourney(file,{signal:t.signal,trustTools:true,directory,runtimeProvider,...flags}).then(()=>({ok:true}),error=>({ok:false,error}));
  const log=(await readdir(directory,{recursive:true}).catch(()=>[])).find(f=>f.endsWith('.ai.ldjson'));
  const rows=log?(await readFile(join(directory,log),'utf8')).trim().split('\n').filter(Boolean).map(l=>JSON.parse(l)):[];
  return {...result,calls,rows};
}

test('a stale locator escalates to the provider and the AI heal is receipted',opts,async t=>{
  const r=await run(t,{});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,1);
  const heals=r.rows.filter(row=>row.heal);
  assert.equal(heals.length,1);
  assert.equal(heals[0].heal.axis,'ai');
  assert.deepEqual(heals[0].heal.from,{by:'css',value:'#gone'});
  assert.deepEqual(heals[0].heal.to,{instruction:'Click checkout'});
});

test('an uncertain provider fails the step loudly with no heal',opts,async t=>{
  const r=await run(t,{provider:'uncertain'});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/missing actionable target/);
  assert.equal(r.rows.filter(row=>row.heal).length,0);
});

test('scenario-level frozen mode is enforced on browser steps: no provider call',opts,async t=>{
  const r=await run(t,{scenario:{ai:{mode:'frozen'}}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/\(frozen\)/);
  assert.equal(r.calls.length,0);
});

test('ai_fallback false on a step blocks the provider',opts,async t=>{
  const r=await run(t,{scenario:{steps:[pinnedStep({ai_fallback:false},true)]}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/ai_fallback forbidden/);
  assert.equal(r.calls.length,0);
});

test('heal forbidden on a step blocks the provider',opts,async t=>{
  const r=await run(t,{scenario:{steps:[pinnedStep({heal:'forbidden'},true)]}});
  assert.equal(r.ok,false);
  assert.match(String(r.error),/heal forbidden/);
  assert.equal(r.calls.length,0);
});

test('narrow uncertainty escalates to the full agent, which performs the step with the intent text',opts,async t=>{
  const r=await run(t,{provider:'narrow-uncertain',scenario:{steps:[pinnedStep({heal:{max_attempts:2}},true),{assert:{css:'#confirmation',text:'Order placed'}}]}});
  assert.ok(r.ok,String(r.error));
  assert.equal(r.calls.length,2);
  assert.match(r.calls[0],/Click checkout/);
  const heals=r.rows.filter(row=>row.heal);
  assert.equal(heals.length,1);
  assert.equal(heals[0].heal.attempt,2);
  assert.equal(heals[0].heal.axis,'ai');
});
