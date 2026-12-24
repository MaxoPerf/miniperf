// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chromium} from 'playwright-core';
import {evaluateRuntime} from '../dist/journey/runtime.js';

test('local compiled browser text uses fresh complete snapshots and no provider',{timeout:30000},async t=>{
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
  await assert.rejects(decide(),/RUNTIME_AI_EVIDENCE_UNAVAILABLE/);
  await page.locator('button').evaluate(el=>el.removeAttribute('data-runtime-ai-redact'));
  await page.addStyleTag({content:'button::after { content: "generated" }'});
  await assert.rejects(decide(),/RUNTIME_AI_EVIDENCE_UNAVAILABLE/);
});
