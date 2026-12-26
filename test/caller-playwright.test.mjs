// tier: integration
// The caller of the compile opens the page with its own copy of Playwright, so its errors are not of the classes that MiniPerf loaded.
import assert from 'node:assert/strict';
import test from 'node:test';
import {createRequire} from 'node:module';
import {launchBrowser} from '../dist/journey/browser.js';
import {chromium} from 'playwright-core';

const require=createRequire(import.meta.url);
function otherCopy(){
  const own=Object.keys(require.cache).filter(key=>/[\\/]playwright-core[\\/]/.test(key)).map(key=>[key,require.cache[key]]);
  for(const [key] of own)delete require.cache[key];
  const copy=require('playwright-core');
  for(const [key,value] of own)require.cache[key]=value;
  return copy;
}

test('a timeout on a page of another Playwright copy is a timeout: the step says why, and nothing was sent',{timeout:90_000},async t=>{
  const other=otherCopy();
  const {errors}=await import('playwright-core');
  assert.notEqual(other.errors.TimeoutError,errors.TimeoutError,'the test needs two copies');
  const browser=await other.chromium.launch({executablePath:process.env.MINIPERF_TEST_CHROME||chromium.executablePath()});
  t.after(()=>browser.close());
  const page=await browser.newPage();
  await page.setContent('<button id="b" onclick="document.title=\'clicked\'">Buy</button><div style="position:fixed;inset:0;background:#fff">over it</div>');
  const own=await launchBrowser('chromium',{timeout:'2s'},t.signal,undefined,undefined,false,undefined,undefined,page);
  await assert.rejects(own.execute({click:{css:'#b'}}),error=>error.name==='TimeoutError'&&error.safeMessage===true&&/covered or moving/.test(error.message)&&/was not sent/.test(error.message));
  await assert.rejects(own.execute({wait:{css:'#never',condition:'visible',timeout:'1s'}}),error=>error.name==='TimeoutError'&&/timed out after 1000ms/.test(error.message));
  assert.equal(await page.title(),'');
});
