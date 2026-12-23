import {PNG} from 'pngjs';
import {test} from 'node:test';
import {once} from 'node:events';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {setTimeout as delay} from 'node:timers/promises';
import {evaluateRuntime} from '../dist/journey/runtime.js';
import {decisionClock} from '../dist/journey/decision-budget.js';
import {runRuntimeStep} from '../dist/journey/runtime-step.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};
const step = action => ({instruction:'Use the selected element', action});
const decision = (e, body) => ({schemaVersion:2, observationId:e.observationId, ...body});
const select = (e, name) => decision(e,{kind:'action',op:'click',targetRef:e.elements.find(r=>r.name===name).ref});

// feature: errorCodes/RUNTIME_AI_INVALID_STEP
test('rejects invalid modes, canceled steps and unsupported origins before inference', async () => {
  const page={url:()=> 'file:///local'};
  const decide=async()=>assert.fail();
  const signal=new AbortController().signal;
  await assert.rejects(evaluateRuntime(step('submit'),page,decide,signal), /RUNTIME_AI_INVALID_STEP/);
  await assert.rejects(evaluateRuntime(step('read'),page,decide,AbortSignal.abort()), /CANCELLED/);
  await assert.rejects(evaluateRuntime(step('read'),page,decide,signal), /NOT_AUTHORIZED/);
});

async function shop(t) {
  const browser = await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page = await browser.newPage();
  await page.route('https://shop.example/**', route=>route.fulfill({contentType:'text/html',body:`
    <input type=password value="not-for-ai"><input aria-label="Product" value="sensitive-value">
    <article data-runtime-ai-redact><span>private data</span></article>
    <p>1234</p><button onclick="window.count=(window.count||0)+1">Purchase</button>
    <a href="https://elsewhere.example/">External</a>`}));
  await page.goto('https://shop.example/');
  return page;
}

test('type and read stay local; click is idempotent and evidence is masked',native,async t=>{
  const page=await shop(t);
  const receipts=[];
  const opts={budget:{remaining:3},onReceipt:r=>receipts.push(r)};
  const signal=new AbortController().signal;
  const images=[];
  const choose=async (instruction,e)=>{
    assert.doesNotMatch(JSON.stringify({instruction,e}),/not-for-ai|sensitive-value|local-input|private data/);
    assert.ok(e.pngBase64.startsWith('iVBOR'));
    assert.equal(e.elements.find(r=>r.name==='External').clickable,false);
    images.push(e.pngBase64);
    return select(e,e.mode==='act'?'Purchase':'Product');
  };
  await evaluateRuntime({...step('type'),input:'local-input'},page,choose,signal,opts);
  assert.equal(await page.locator('[aria-label]').inputValue(),'local-input');
  await page.locator('[aria-label]').blur(); // Remove Chromium focus ring before comparing the masked viewport.
  assert.equal(await evaluateRuntime(step('read'),page,choose,signal,opts),'local-input');
  assert.equal(images[0]===images[1],true);
  const click=()=>evaluateRuntime(step('act'),page,choose,signal,{...opts, invocationId:'same-click'});
  await Promise.all([click(),click()]);
  assert.equal(await page.evaluate(()=>window.count),1);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['typed','read','clicked']);
  assert.doesNotMatch(JSON.stringify(receipts),/local-input|pngBase64|private data/);
  await assert.rejects(evaluateRuntime(step('act'),page,choose,signal,opts), /BUDGET_EXCEEDED/);
});

test('P2 a submitted action redirected to another origin stays uncertain on same-page redelivery',native,async t=>{
  async function listen(handler) {
    const server=createServer(handler);
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(()=>{server.closeAllConnections();server.close()});
    return 'http://127.0.0.1:'+server.address().port;
  }
  let submissions=0, decisions=0;
  const destination=await listen((_,res)=>res.end('Received'));
  const origin=await listen((req,res)=>{
    if(req.method==='POST' && req.url==='/purchase'){
      submissions++;
      res.writeHead(303,{location:destination+'/received'}).end();
    }else if(req.url==='/'){
      res.writeHead(200,{'content-type':'text/html'}).end(
        '<form method="post" action="/purchase"><button>Purchase</button></form>');
    }else res.writeHead(404).end();
  });
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.goto(origin);
  const receipts=[];
  const opts={invocationId:'redirected-order',requiredOrigin:origin,budget:{remaining:3},onReceipt:r=>receipts.push(r)};
  const click=(action=step('act'))=>evaluateRuntime(action,page,async(_,e)=>{
    decisions++;
    return select(e,'Purchase');
  },t.signal,opts);
  const uncertain={message:'RUNTIME_AI_ACTION_UNCERTAIN'};
  await Promise.all([assert.rejects(click(),uncertain),assert.rejects(click(),uncertain)]);
  assert.equal(page.url(),destination+'/received');
  // Return to a dispatchable form to prove that the ledger prevents a second submission.
  await page.goto(origin);
  await assert.rejects(click(),uncertain);
  await assert.rejects(click({...step('act'),instruction:'A different order'}),{message:'RUNTIME_AI_NOT_AUTHORIZED'});
  assert.equal(submissions,1);
  assert.equal(decisions,1);
  assert.equal(opts.budget.remaining,2);
  assert.deepEqual(receipts.map(r=>[r.invocationId,r.outcome,r.reasonCode,r.decisions]),
    [['redirected-order','operational_failure',uncertain.message,1]]);
});

// A failed fence release used to produce an uncertainty error with a passing receipt.
test('a failed release after a real click produces one operational failure and never resends',native,async t=>{
  const page=await shop(t);
  const receipts=[];
  let releases=0;
  const opts={invocationId:'release-failure',onReceipt:r=>receipts.push(r),
    acquire:()=>()=>{releases++;throw Error('private fence error')}};
  const click=()=>evaluateRuntime(step('act'),page,async(_,e)=>select(e,'Purchase'),t.signal,opts);
  await assert.rejects(click(),{message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  await assert.rejects(click(),{message:'RUNTIME_AI_ACTION_UNCERTAIN'});
  assert.equal(await page.evaluate(()=>window.count),1);
  assert.equal(releases,1);
  assert.deepEqual(receipts.map(r=>[r.outcome,r.reasonCode,r.decisions]),
    [['operational_failure','RUNTIME_AI_ACTION_UNCERTAIN',1]]);
  assert.doesNotMatch(JSON.stringify(receipts),/private fence error/);
});

test('rejects stale decisions, out-of-mode actions, stale nodes and cancelled dispatch',native,async t=>{
  const page=await shop(t);
  const ctrl=new AbortController();
  const run=(mode,choose)=>evaluateRuntime(step(mode),page,async(_,e)=>choose(e),ctrl.signal);
  await assert.rejects(run('act',e=>({...select(e,'Purchase'),observationId:'wrong'})), /TARGET_CHANGED/);
  await assert.rejects(run('assert',e=>select(e,'Purchase')), /PROVIDER_UNAVAILABLE/);
  await assert.rejects(run('act',e=>select(e,'External')), /TARGET_CHANGED/);
  await assert.rejects(run('act',async e=>{
    await page.locator('button').evaluate(el=>el.replaceWith(el.cloneNode(true)));
    return select(e,'Purchase');
  }), /TARGET_CHANGED/);
  await assert.rejects(run('act',async e=>{ctrl.abort(); return select(e,'Purchase')}), /CANCELLED/);
  assert.equal(await page.evaluate(()=>window.count),undefined);
});

// feature: errorCodes/RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED
test('an exhausted free allowance fails the step as RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED',native,async t=>{
  const page=await shop(t);
  const exhausted=async()=>{throw Object.assign(new Error('quota'),{code:'free_exhausted'});};
  await assert.rejects(evaluateRuntime(step('act'),page,exhausted,new AbortController().signal),
    {message:'RUNTIME_AI_FREE_ALLOWANCE_EXHAUSTED'});
  assert.equal(await page.evaluate(()=>window.count),undefined);
});

test('real visual evidence differs despite identical text and false assertions fail',native,async t=>{
  const page=await shop(t);
  const run=async color=>{
    await page.evaluate(c=>document.body.style.backgroundColor=c,color);
    return evaluateRuntime(step('assert'),page,async(_,e)=>{
      const raw=PNG.sync.read(await page.screenshot({scale:'css'}));
      const actual=PNG.sync.read(Buffer.from(e.pngBase64,'base64'));
      const boxes=await page.locator('input, article').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
      for(const {left,right,top,bottom} of boxes){
        for(let y=top-1;y<=bottom;y++)for(let x=left-1;x<=right;x++)
          raw.data.writeUInt32BE(255,4*(y*raw.width+x));
      }
      assert.equal(raw.data.equals(actual.data),true);
      return decision(e,{kind:'assertion', outcome:color==='red'?'pass':'fail'});
    },new AbortController().signal);
  };
  await run('red');
  await assert.rejects(run('blue'),{name:'AssertionError',message:'RUNTIME_AI_ASSERTION_FALSE'});
});

test('wait and scroll reobserve with a shared budget and cancellation stops pending inference',native,async t=>{
  const page=await shop(t);
  await page.evaluate(()=>document.body.style.height='3000px');
  const ctrl=new AbortController();
  const ids=new Set();
  const budget={remaining:4};
  await evaluateRuntime(step('act'),page,async(_,e)=>{
    ids.add(e.observationId);
    if(ids.size===1) return decision(e,{kind:'wait',ms:1});
    if(ids.size===2) return decision(e,{kind:'action',op:'scroll',distancePx:5,direction:'down'});
    return select(e,'Purchase');
  },ctrl.signal,{budget});
  assert.equal(await page.evaluate(()=>scrollY),5);
  assert.equal(ids.size,3);
  assert.equal(budget.remaining,1);
  let interrupted;
  await assert.rejects(evaluateRuntime(step('assert'),page,async(_,e,signal)=>{
    interrupted=signal;
    ctrl.abort();
    return new Promise(()=>{});
  },ctrl.signal,{budget}),/CANCELLED/);
  assert.equal(interrupted.aborted,true);
  assert.equal(budget.remaining,0);
});

test('a check may scroll to its evidence, and then still judges the page it sees',native,async t=>{
  const page=await shop(t);
  await page.evaluate(()=>document.body.style.height='3000px');
  const seen=[];
  const judge=outcome=>async(_,e)=>{
    seen.push(e.observationId);
    return seen.length===1 ? decision(e,{kind:'action',op:'scroll',distancePx:7,direction:'down'}) : decision(e,{kind:'assertion',outcome});
  };
  const budget={remaining:4};
  await evaluateRuntime(step('assert'),page,judge('pass'),new AbortController().signal,{budget});
  assert.equal(await page.evaluate(()=>scrollY),7);
  assert.equal(new Set(seen).size,2);
  assert.equal(budget.remaining,2);
  // A longer scroll than the viewport moves by one viewport.
  await page.evaluate(()=>scrollTo(0,0));
  let asked=0;
  await evaluateRuntime(step('assert'),page,async(_,e)=>decision(e,asked++?{kind:'assertion',outcome:'pass'}
    :{kind:'action',op:'scroll',distancePx:2048,direction:'down'}),new AbortController().signal,{budget:{remaining:2}});
  assert.equal(await page.evaluate(()=>scrollY),await page.evaluate(()=>innerHeight));
  seen.length=0;
  await assert.rejects(evaluateRuntime(step('assert'),page,judge('fail'),new AbortController().signal,{budget}),{name:'AssertionError'});
  await assert.rejects(evaluateRuntime(step('assert'),page,async(_,e)=>select(e,'Purchase'),new AbortController().signal,{budget:{remaining:1}}),/PROVIDER_UNAVAILABLE/);
});

test('masked input focus outlines cannot invalidate an adjacent read, but visible changes still do',native,async t=>{
  const page=await shop(t);
  const input=page.locator('[aria-label]');
  await input.fill('local-only');
  const read=async mutate=>evaluateRuntime(step('read'),page,async(_,e)=>{
    await mutate();
    return select(e,'Product');
  },new AbortController().signal);
  assert.equal(await read(()=>input.evaluate(el=>el.style.outline='4px solid red')),'local-only');
  assert.equal(await input.evaluate(el=>el===document.activeElement&&getComputedStyle(el).outlineWidth==='4px'),true);
  await assert.rejects(read(()=>page.evaluate(()=>document.body.style.backgroundColor='green')),/TARGET_CHANGED/);
});

test('redacted text cannot paint outside its mask or change evidence through a shadow',native,async t=>{
  const page=await shop(t);
  const article=page.locator('article');
  await article.evaluate(el=>el.style.textShadow='0 30px red');
  const read=()=>evaluateRuntime(step('read'),page,async(_,e)=>{
    await article.evaluate(el=>el.style.textShadow='0 30px blue');
    return select(e,'Product');
  },new AbortController().signal);
  assert.equal(await read(),'sensitive-value');
  assert.match(await article.evaluate(el=>getComputedStyle(el).textShadow),/0, 0, 255/);
});

test('one transient Chrome capture failure after inference retries only the screenshot',native,async t=>{
  const page=await shop(t);
  const screenshot=page.screenshot.bind(page);
  const failure=new Error('page.screenshot: Protocol error (Page.captureScreenshot): Unable to capture screenshot');
  const stop=new AbortController();
  let shots=0,decisions=0;
  const click=()=>evaluateRuntime(step('act'),page,async(_,e)=>{
    decisions++;
    return select(e,'Purchase');
  },stop.signal);
  page.screenshot=async options=>{
    if(++shots===2) throw failure;
    return screenshot(options);
  };
  await click();
  assert.equal(shots,3);
  assert.equal(decisions,1);
  assert.equal(await page.evaluate(()=>window.count),1);

  shots=0;
  page.screenshot=async()=>{shots++;throw failure};
  await assert.rejects(click(),/EVIDENCE_UNAVAILABLE/);
  assert.equal(shots,2);
  page.screenshot=async()=>{shots++;throw new Error('unrelated error')};
  await assert.rejects(click(),/EVIDENCE_UNAVAILABLE/);
  assert.equal(shots,3);
  page.screenshot=async()=>{shots++;stop.abort();throw failure};
  await assert.rejects(click(),/CANCELLED/);
  assert.equal(shots,4);
  assert.equal(decisions,1);
  assert.equal(await page.evaluate(()=>window.count),1);
});

test('a provider refusal is reported apart from authorization and availability',native,async t=>{
  const page=await shop(t);
  const receipts=[];
  for(const [code,reason] of [['refused','PROVIDER_REFUSED'],['unsupported_operation','PROVIDER_UNAVAILABLE']]){
    await assert.rejects(evaluateRuntime(step('act'),page,async()=>{throw Object.assign(Error('private'),{code})},
      t.signal,{onReceipt:r=>receipts.push(r)}),{message:'RUNTIME_AI_'+reason});
    assert.equal(receipts.at(-1).reasonCode,'RUNTIME_AI_'+reason);
  }
});

test('a check looks again when the page changed while AI decided, and a wait lasts until the page changes',native,async t=>{
  const page=await shop(t);
  const verdicts=[];
  await evaluateRuntime(step('assert'),page,async(_,e)=>{
    // The page changes while the first answer is on its way. That answer must not count.
    if(verdicts.push(e.observationId)===1)await page.evaluate(()=>{document.body.append(Object.assign(document.createElement('p'),{textContent:'Saved'}));});
    return decision(e,{kind:'assertion',outcome:verdicts.length===1?'fail':'pass'});
  },t.signal);
  assert.equal(new Set(verdicts).size,2);
  let count=0;
  await assert.rejects(evaluateRuntime(step('assert'),page,async(_,e)=>{
    await page.evaluate(n=>{document.body.append(Object.assign(document.createElement('p'),{textContent:'tick '+n}));},++count);
    return decision(e,{kind:'assertion',outcome:'pass'});
  },t.signal),/TARGET_CHANGED/);
  assert.equal(count,3);
  await page.evaluate(()=>setTimeout(()=>{document.body.append(Object.assign(document.createElement('p'),{textContent:'Loaded'}));},700));
  const seen=[];
  await evaluateRuntime(step('assert'),page,async(_,e)=>{
    seen.push(e.elements.some(item=>item.name==='Loaded'));
    return decision(e,seen.at(-1)?{kind:'assertion',outcome:'pass'}:{kind:'wait',ms:100});
  },t.signal);
  assert.deepEqual(seen,[false,true]);
});

test('receipts time inference, tools, the browser driver and the application separately',native,async t=>{
  const page=await shop(t);
  const receipts=[];
  let decisions=0;
  const active={page,markChanged:()=>delay(150)};
  const provider={async decide(_,e,signal,access){
    await delay(50);
    if(!decisions++) return decision(e,{kind:'wait',ms:100});
    await access.call('shop.price',{});
    return select(e,'Purchase');
  }};
  const access={names:['shop.price'],call:()=>delay(400,1)};
  const started=performance.now();
  await runRuntimeStep({...step('act'),tools:['shop.price']},undefined,active,provider,t.signal,access,
    {onReceipt:r=>receipts.push(r)});
  const elapsed=performance.now()-started;
  assert.equal(receipts.length,1);
  const {aiMs,toolMs,driverMs,actionMs,appMs}=receipts[0];
  assert.ok(toolMs>=390,'tool '+toolMs);
  assert.ok(aiMs>=90&&aiMs<390,'inference excludes tools: '+aiMs);
  assert.ok(appMs>=240,'requested wait and settle: '+appMs);
  assert.ok(driverMs>0&&actionMs>=0);
  assert.ok(aiMs+toolMs+driverMs+actionMs+appMs<=elapsed+5,'parts do not overlap');
});

test('a browser decision with a lost AI tool outcome is uncertain',native,async t=>{
  const page=await shop(t);
  for(const tools of [['shop.write'],[{call:'shop.write'}]]){
    const receipts=[];
    const provider={async decide(_,e,signal,access){
      if(access?.names.length)await access.call('shop.write',{}).catch(()=>{throw Error('provider failed');});
      return select(e,'Purchase');
    }};
    const access={names:['shop.write'],call:()=>Promise.reject(new DOMException('lost','UncertainError'))};
    await assert.rejects(runRuntimeStep({...step('act'),tools},undefined,{page},provider,t.signal,access,
      {onReceipt:r=>receipts.push(r)}),{message:'RUNTIME_AI_ACTION_UNCERTAIN'});
    assert.deepEqual(receipts.map(r=>r.reasonCode),['RUNTIME_AI_ACTION_UNCERTAIN']);
  }
});

test('a failed settle still emits the one receipt',native,async t=>{
  const page=await shop(t);
  const receipts=[];
  const active={page,markChanged:async()=>{throw Error('settle failed')}};
  await assert.rejects(runRuntimeStep(step('act'),undefined,active,{decide:async(_,e)=>select(e,'Purchase')},
    t.signal,undefined,{onReceipt:r=>receipts.push(r)}),/settle failed/);
  assert.deepEqual(receipts.map(r=>r.reasonCode),['clicked']);
});

test('hook time inside a decision is neither inference nor driver time, and hook errors stay hook errors',native,async t=>{
  const {decisionClock}=await import('../dist/journey/decision-budget.js');
  const page=await shop(t);
  const receipts=[];
  async function evaluate(hook){
    const clock=decisionClock();
    await evaluateRuntime(step('assert'),page,async(_,e)=>{
      await clock.off(hook);
      return decision(e,{kind:'assertion',outcome:'pass'});
    },new AbortController().signal,{clock,onReceipt:r=>receipts.push(r)});
  }
  await evaluate(()=>delay(1500));
  assert.ok(receipts[0].aiMs<1000,'aiMs '+receipts[0].aiMs);
  assert.ok(receipts[0].driverMs<1500,'driverMs '+receipts[0].driverMs);
  await assert.rejects(evaluate(()=>{throw Error('hook-broke');}),/RUNTIME_AI_HOOK_FAILED/);
  assert.equal(receipts[1].reasonCode,'RUNTIME_AI_HOOK_FAILED');
});

test('a dense page sends no more elements than the managed worker accepts',native,async t=>{
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage({viewport:{width:1200,height:2000}});
  await page.route('https://shop.example/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',
    body:Array.from({length:96},(_,i)=>'<button style="width:380px;height:40px;overflow:hidden" '+
      'onclick="window.picked='+i+'">'+i+' '+'Größe 价格 '.repeat(20)+'</button>').join('')}));
  await page.goto('https://shop.example/');
  let sent;
  await evaluateRuntime(step('act'),page,async(_,e)=>{
    sent=e.elements;
    return decision(e,{kind:'action',op:'click',targetRef:e.elements.at(-1).ref});
  },new AbortController().signal);
  const size=Buffer.byteLength(JSON.stringify(sent));
  assert.ok(size<=10240&&size>9500,'sent '+size+' bytes');
  assert.ok(sent.length<96);
  assert.deepEqual(sent.map(el=>el.ref),sent.map((_,i)=>'e-'+(i+1)));
  assert.equal(await page.evaluate(()=>window.picked),sent.length-1);
});

// TASK-2019: the sent boundary is the instant input is delivered; a target that never became actionable was not sent.
// acquire runs right before the action, so a change made there is invisible to the evidence.
const lateChange=(page,change)=>({acquire:()=>{page.evaluate(change).catch(()=>{});return ()=>{};}});
async function notSent(t,input,mode,name,change) {
  const page=await shop(t);
  const clock=decisionClock();
  const receipts=[];
  await assert.rejects(evaluateRuntime({...step(mode),input},page,async(_,e)=>select(e,name),t.signal,
    {...lateChange(page,change),clock:{...clock,start:()=>clock.start(3000)},onReceipt:r=>receipts.push(r)}),
  error=>/RUNTIME_AI_(TIMEOUT|EVIDENCE_UNAVAILABLE)/.test(error.message));
  assert.ok(!receipts.some(r=>r.reasonCode==='RUNTIME_AI_ACTION_UNCERTAIN'),JSON.stringify(receipts));
  return page;
}

test('P2 a click on a target that became covered is a timeout and never ACTION_UNCERTAIN',native,async t=>{
  const page=await notSent(t,undefined,'act','Purchase',()=>{
    document.querySelector('button').onclick=()=>{window.clicked=1};
    const cover=document.createElement('div');
    cover.style.cssText='position:fixed;inset:0';
    document.body.append(cover);
  });
  assert.equal(await page.evaluate(()=>window.clicked),undefined);
});

test('P2 a type into a field that became read-only is a timeout and never ACTION_UNCERTAIN',native,async t=>{
  const page=await notSent(t,'x','type','Product',()=>{document.querySelector('[aria-label]').readOnly=true;});
  assert.equal(await page.locator('[aria-label]').inputValue(),'sensitive-value');
});

// Main's wait driver only needs a visible target, so a disabled one must not hit the type/click pre-dispatch checks.
test('a wait on a visible disabled target passes at once',native,async t=>{
  const browser=await chromium.launch({executablePath});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://shop.example/**',route=>route.fulfill({contentType:'text/html',body:'<h1>Welcome</h1><button disabled>Purchase</button>'}));
  await page.goto('https://shop.example/');
  const start=Date.now();
  await evaluateRuntime({action:'act',instruction:'Wait for Purchase',runtimeOperation:'wait',runtimeArguments:{timeout:'1s'}},page,
    async(_,e)=>select(e,'Purchase'),t.signal);
  assert.ok(Date.now()-start<5000,'took '+(Date.now()-start)+' ms');
});

test('a check knows how many replies are left, and what a scroll left behind only until the page changes',native,async t=>{
  const page=await shop(t);
  await page.evaluate(()=>document.body.style.height='3000px');
  const seen=[];
  const replies=[{kind:'action',op:'scroll',distancePx:5,direction:'down'},{kind:'wait',ms:1},{kind:'assertion',outcome:'pass'}];
  const active={page,markChanged:async()=>{},settle:async()=>{}};
  await runRuntimeStep(step('assert'),undefined,active,{remember:true,decide:async(_,e)=>{seen.push(e);return decision(e,replies[seen.length-1]);}},
    new AbortController().signal,undefined,{budget:{remaining:9}});
  const left=seen.map(e=>e.repliesLeft);
  assert.deepEqual(left,left.map((_,i)=>left[0]-i),'a wait uses a reply too');
  assert.deepEqual(seen.map(e=>'earlier' in e),[false,true,false]);
});

test('a clock on the page does not stop a check, and other changes still do',native,async t=>{
  const page=await shop(t);
  await page.evaluate(()=>{const p=document.createElement('p');p.id='clock';document.body.append(p);p.textContent='Open for 10 seconds';});
  let asked=0;
  const run=(change,outcomes)=>{
    asked=0;
    return evaluateRuntime(step('assert'),page,async(_,e)=>{await page.evaluate(change);return decision(e,{kind:'assertion',outcome:outcomes[asked++]});},
      new AbortController().signal,{budget:{remaining:9}});
  };
  const tick=()=>{const p=document.getElementById('clock');p.textContent=p.textContent.replace(/\d+/,n=>10+(Number(n)+1)%80);};
  await run(tick,['pass','pass']);
  assert.equal(asked,2);
  await assert.rejects(run(tick,['fail','fail']),{name:'AssertionError'});
  await assert.rejects(run(tick,['pass','fail','pass']),/TARGET_CHANGED/);
  await assert.rejects(run(()=>{const p=document.getElementById('clock');p.textContent+=' more';},['pass','pass','pass']),/TARGET_CHANGED/);
  assert.equal(asked,3);
});
