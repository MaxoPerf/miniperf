// tier: integration
import assert from 'node:assert/strict';
import test from 'node:test';
import {launchBrowser} from '../dist/journey/browser.js';
import {playwrightPageSession} from '../dist/journey/page-session.js';

const html='<title>Shop</title><h1>Welcome</h1><button id="go">Sign in</button><a href="#x">Help</a>'+
  '<input id="user" name="user" value="alice-secret-value"><input id="pw" type="password">';

// Every call crosses JSON, as it would over a network.
const json=value=>value===undefined?undefined:JSON.parse(JSON.stringify(value));
function remote(session){
  return {snapshot:async o=>json(await session.snapshot(json(o))),execute:async(s,o)=>json(await session.execute(json(s),json(o))),
    count:async l=>json(await session.count(json(l))),findText:async t=>json(await session.findText(t))};
}

test('a page session that only speaks JSON passes the conformance checks',{timeout:60_000},async t=>{
  const browser=await launchBrowser('chromium',{},AbortSignal.timeout(50_000));
  t.after(()=>browser.close());
  await browser.page.goto('data:text/html,'+encodeURIComponent(html));
  const page=remote(playwrightPageSession(browser.page,step=>browser.execute(step)));

  const snap=await page.snapshot();
  assert.equal(snap.title,'Shop');
  assert.equal(snap.truncated,false);
  const button=snap.elements.find(e=>e.element.tag==='button');
  assert.deepEqual([button.role,button.visible,button.element.accessibleName],['button',true,'Sign in']);
  assert.ok(button.element.locators.some(l=>l.css==='#go'));
  assert.ok(!JSON.stringify(snap.elements).includes('alice-secret-value'),'field values stay on the page');

  assert.deepEqual(await page.count([{css:'#go'},{role:'button',name:'Sign in'},{css:'#none'}]),[1,1,0]);
  assert.deepEqual(await page.findText('Welcome'),[{text:'Welcome'}]);
  assert.deepEqual(await page.findText('Nothing here'),[]);

  assert.deepEqual(await page.execute({click:{css:'#go'}},{timeoutMs:5000}),{ok:true});
  const failed=await page.execute({click:{css:'#none'}},{timeoutMs:1500});
  assert.equal(failed.ok,false);
  assert.equal(typeof failed.error,'string');
});
