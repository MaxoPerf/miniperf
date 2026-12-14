import {PNG} from 'pngjs';
import {test} from 'node:test';
import {once} from 'node:events';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};
const step = action => ({instruction:'Use the selected element', action});
const decision = (e, body) => ({schemaVersion:2, observationId:e.observationId, ...body});
const select = (e, name) => decision(e,{kind:'action',op:'click',targetRef:e.elements.find(r=>r.name===name).ref});

test('rejects invalid modes, canceled steps and unsupported origins before inference', async () => {
  const page={url:()=> 'file:///local'};
  const decide=async()=>assert.fail();
  const signal=new AbortController().signal;
  await assert.rejects(evaluateRuntime(step('submit'),page,decide,signal), /INVALID/);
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

test('a submitted action redirected to another origin stays uncertain on same-page redelivery',native,async t=>{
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
