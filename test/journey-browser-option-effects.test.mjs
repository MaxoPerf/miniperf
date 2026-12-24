// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {launchBrowser} from '../dist/journey/browser.js';

// TASK-1936 AC3: device, permissions, proxy, version and headless options take effect on real browsers.
const chrome=process.env.MINIPERF_TEST_CHROME;
const never=()=>new AbortController().signal;

for(const [name,options,skip] of [
  ['chrome',{executablePath:chrome},!chrome&&'Set MINIPERF_TEST_CHROME'],
  ['firefox',{},process.env.MINIPERF_TEST_FIREFOX==='0'&&'Firefox disabled'],
  ['webkit',{},!process.env.MINIPERF_TEST_WEBKIT&&'Set MINIPERF_TEST_WEBKIT=1'],
]) {
  test(`${name}: device, permissions, proxy and version options take effect`,{skip,timeout:120000},async t=>{
    const seen=[];
    // Acts as the proxy: the .invalid target only resolves if the browser really uses it.
    const proxy=createServer((req,res)=>{seen.push(req.url);res.setHeader('content-type','text/html');res.end('<meta name="viewport" content="width=device-width"><title>Proxied</title>');});
    proxy.listen(0,'127.0.0.1');await once(proxy,'listening');
    t.after(()=>proxy.close());
    const base={...options,timeout:'45s'};
    const device=name==='firefox'?'Desktop Firefox HiDPI':'iPhone 13';
    const s=await launchBrowser(name,{...base,device,permissions:name==='chrome'?['geolocation']:undefined,
      proxy:{server:'http://127.0.0.1:'+proxy.address().port}},never());
    t.after(()=>s.close());
    await s.execute({go:'http://options.invalid/page'});
    await s.execute({assertTitle:'Proxied'});
    assert.ok(seen.includes('http://options.invalid/page'),seen.join());
    assert.equal(await s.page.evaluate(()=>devicePixelRatio),name==='firefox'?2:3);
    if(name==='chrome') assert.equal(await s.page.evaluate(async()=>(await navigator.permissions.query({name:'geolocation'})).state),'granted');
    const version=s.page.context().browser().version();
    await s.close();
    const pinned=await launchBrowser(name,{...base,version,headless:true},never());
    await pinned.close();
    await assert.rejects(launchBrowser(name,{...base,version:'1.0'},never()),/version mismatch/);
  });
}
