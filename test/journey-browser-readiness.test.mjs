// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {launchBrowser} from '../dist/journey/browser.js';

// Readiness reasons that must not depend on how fast the browser answers.
const chrome=process.env.MINIPERF_TEST_CHROME;
const page=`<title>Readiness</title>
<style>@keyframes mv{from{transform:translateX(0)}to{transform:translateX(300px)}}#moving{animation:mv 1s linear infinite alternate;width:50px}</style>
<button class="dup">1</button><button class="dup">2</button>
<div id="src" draggable="true">src</div><div id="moving">moving</div><div id="dst">dst</div>
<button id="none" style="display:none">none</button><div id="hdst" style="display:none">hdst</div>`;

async function open(t) {
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(page);});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'readiness-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const s=await launchBrowser('chrome',{executablePath:chrome,timeout:'30s',viewport:{width:800,height:600}},new AbortController().signal,dir);
  t.after(()=>s.close());
  await s.execute({go:'http://127.0.0.1:'+server.address().port+'/'});
  return s;
}
const fail=(s,step)=>s.execute(step).then(()=>assert.fail('step passed'),error=>error);
const message=(action,reason,ms)=>`Browser ${action}: timed out after ${ms}ms waiting for the target (${reason}). The ${action} was not sent; safe to run again. Raise browser.timeout or fix the target.`;
const skip=!chrome&&'Set MINIPERF_TEST_CHROME';

// The deadline is spent before the first probe, so the probes time out and the reason is diagnosed.
test('a strict-mode violation found while diagnosing a spent deadline is a failure, not a safe timeout',{skip},async t=>{
  const error=await fail(await open(t),{click:{target:'.dup',timeout:'1ms'}});
  assert.ok(!['UncertainError','TimeoutError'].includes(error.name),`${error.name}: ${error.message}`);
  assert.match(error.message,/strict mode|several elements match|failed, check the page and selector/i);
});

test('an array match that is present but not attached in time is gated with its reason',{skip},async t=>{
  const error=await fail(await open(t),{hover:{target:[{css:'#none'},{css:'#hdst'}],timeout:'1ms'}});
  assert.equal(error.name,'TimeoutError');
  assert.equal(error.message,message('hover','hidden',1));
});

test('a list of selectors with no match says that nothing was found and nothing was sent',{skip},async t=>{
  const error=await fail(await open(t),{click:{target:[{css:'#absent'},{css:'#neither'}],timeout:'300ms'}});
  assert.equal(error.name,'TimeoutError');
  assert.equal(error.message,message('click','not found',300));
});

test('drag with a usable source that never settles still names the missing target',{skip},async t=>{
  const error=await fail(await open(t),{drag:{source:'#moving',target:'#nothing',timeout:'700ms'}});
  assert.equal(error.name,'TimeoutError');
  assert.equal(error.message,message('drag','not found',700));
});
