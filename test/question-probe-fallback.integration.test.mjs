// tier: integration
// A browser that cannot open a second context (a context that reports no browser) gets one probe in the context of the visit, then none.
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {runProbe,LookRefused} from '../dist/journey/question-look.js';

test('the one probe of a visit that has no second context restores its cookies, and later probes are refused',{timeout:90000},async t=>{
  const server=createServer((request,response)=>{
    const headers={'content-type':'text/html'};
    if(request.url==='/')headers['set-cookie']='session=abc; Path=/';
    if(request.url==='/orders/125')headers['set-cookie']='cart=filled; Path=/';
    response.writeHead(200,headers).end('<h1>Orders</h1><a href="/orders/125">Order 125</a>');
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  const dir=await mkdtemp(join(tmpdir(),'probe-fallback-'));
  const origin='http://127.0.0.1:'+server.address().port;
  const context=await chromium.launchPersistentContext(dir,{executablePath:process.env.MINIPERF_TEST_CHROME||chromium.executablePath()});
  t.after(async()=>{await context.close();server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const real=context.pages()[0]??await context.newPage();
  // The context of the visit reports no browser, as one of a connected browser can: nothing else about it changes.
  const visit=new Proxy(context,{get:(target,key)=>key==='browser'?()=>null:typeof target[key]==='function'?target[key].bind(target):target[key]});
  const main=new Proxy(real,{get:(target,key)=>key==='context'?()=>visit:typeof target[key]==='function'?target[key].bind(target):target[key]});
  assert.equal(main.context().browser(),null);
  await main.goto(origin+'/');
  const names=async()=>(await context.cookies()).map(cookie=>cookie.name).sort();
  assert.deepEqual(await names(),['session']);
  const env={main,secrets:[],seen:new Set([origin+'/orders/125']),approved:o=>o===origin,signal:AbortSignal.timeout(60000)};
  await runProbe(env,{kind:'open',target:origin+'/orders/125'});
  assert.deepEqual(await names(),['session'],'the cookie that the probe got is gone and the visit has its own');
  assert.equal(main.url(),origin+'/');
  await assert.rejects(runProbe(env,{kind:'open',target:origin+'/orders/125'}),error=>error instanceof LookRefused&&/Probes are off for this visit/.test(error.message));
  assert.deepEqual(await names(),['session']);
});
