// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';

test('local compiled browser text reads the page fresh and calls no provider',{timeout:30000},async t=>{
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.route('https://shop.example/',route=>route.fulfill({contentType:'text/html',body:'<button>pending</button>'}));
  await page.goto('https://shop.example/');
  const predicate={version:1,domain:'browser',cases:[{test:{kind:'text',contains:'confirmed'},value:true}]};
  const provider=async()=>{throw Error('Unexpected provider call');};
  const decide=()=>evaluateRuntime({action:'decide',instruction:'Confirmed?'},page,provider,t.signal,{predicate,budget:{remaining:0}});
  assert.equal(await decide(),false);
  await page.locator('button').evaluate(el=>el.textContent='confirmed');
  assert.equal(await decide(),true);
  await page.locator('button').evaluate(el=>el.setAttribute('data-runtime-ai-redact',''));
  assert.equal(await decide(),true,'the mark hides text from a model, not from a local check');
});

// Every real page has icons, styled bullets or content below the fold. Each of them used to stop the run.
test('compiled conditions decide on a page like a real one',{timeout:30000},async t=>{
  const browser=await chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  const cards=Array.from({length:120},(_,i)=>`<article><h2>Item ${i}</h2><button>Add to cart</button></article>`).join('');
  const shop=extra=>`<style>li::before{content:"-"}@keyframes spin{to{transform:rotate(1turn)}}svg{animation:spin 1s infinite}</style>
    <svg width="9" height="9"><circle r="4"/></svg><input type="password"><canvas></canvas><x-badge>New</x-badge>
    <ul><li>Books</li></ul>${cards}<p>Free\u00a0shipping
    today</p><button hidden>Checkout</button>${extra}`;
  let body=shop('');
  await page.route('https://shop.example/**',route=>route.fulfill({contentType:'text/html; charset=utf-8',
    body:route.request().url().endsWith('/frame')?'<p>Sold out</p>':body}));
  const provider=async()=>{throw Error('Unexpected provider call');};
  const decide=test=>evaluateRuntime({action:'decide',instruction:'Ready?'},page,provider,t.signal,
    {predicate:{version:1,domain:'browser',cases:[{test,value:true}]},budget:{remaining:0}});
  const text=contains=>decide({kind:'text',contains}),button=name=>decide({kind:'element',role:'button',name});
  await page.goto('https://shop.example/');
  assert.equal(await text('Item 119'),true,'below the fold');
  assert.equal(await text('Free shipping today'),true,'any white space');
  assert.equal(await text('Sold out'),false);
  assert.equal(await button('Add to cart'),true,'repeated');
  assert.equal(await button('Checkout'),false,'not visible');
  await page.evaluate(()=>{document.querySelector('x-badge').attachShadow({mode:'open'}).innerHTML='<style>p{color:red}</style><p>Members only</p>';});
  assert.equal(await text('Members only'),true,'shadow root');
  assert.equal(await text('color:red'),false);
  body=shop('<iframe src="/frame"></iframe>');
  await page.goto('https://shop.example/');
  assert.equal(await text('Books'),true,'found text needs no frame');
  await assert.rejects(text('Sold out'),/RUNTIME_AI_EVIDENCE_UNAVAILABLE/);
});
