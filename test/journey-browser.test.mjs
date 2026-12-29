// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, errors } from 'playwright-core';
import { isBrowserStep, launchBrowser } from '../dist/journey/browser.js';
import { executeProject } from '../dist/journey/engine.js';
import { parseProject } from '../dist/journey/project.js';

const executablePath = process.env.MINIPERF_TEST_CHROME;
const native = {skip: !executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable', timeout: 30000};

test('browser capability validation runs before allocation', async () => {
  const signal = new AbortController().signal;
  assert.equal(isBrowserStep({click: '#button'}), true);
  assert.equal(isBrowserStep({action:'switchFrame',target:'name=inner'}), true);
  assert.equal(isBrowserStep({request: {method:'GET'}}), false);
  await assert.rejects(launchBrowser('safari', {}, signal), /Safari.*WebDriver/);
  await assert.rejects(launchBrowser('firefox', {cdp:'http://127.0.0.1:1'}, signal), /CDP/);
  await assert.rejects(launchBrowser('chrome', {device:'Not a Device'}, signal), /device/);
  await assert.rejects(launchBrowser('chrome', {unknownKey:true}, signal), /unknownKey/);
  await assert.rejects(launchBrowser('chrome', {}, AbortSignal.abort()), {name:'AbortError'});
});

// feature: stepActions/go stepActions/click stepActions/type stepActions/read stepActions/openWindow stepActions/closeWindow stepActions/switchFrame
// feature: stepActions/storeText stepActions/storeValue stepActions/storeCookie stepActions/setCookie
test('native actions share a page, isolate contexts, support frames, fallback and flush recording', {...native,timeout:60000}, async t => {
  const dir = await mkdtemp(join(process.cwd(), '.browser-'));
  let session;
  t.after(async () => {
    try { await session?.close(); }
    finally { await rm(dir, {recursive:true,force:true}); }
  });
  const server = createServer((_, res) => {
    res.setHeader('content-type','text/html');
    res.end(`<title>Shop</title>
      <label>Product<input id="product" name="productName"></label>
      <button onclick="setTimeout(() => document.querySelector('output').innerText=document.querySelector('input').value,150)">Search</button>
      <output></output>
      <iframe name="inner" srcdoc="<h1>Inside</h1>"></iframe>
      <div id="host"></div>
      <script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<b>Shadow</b>';</script>`);
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(() => server.close());
  const url = 'http://127.0.0.1:' + server.address().port;
  const controller = new AbortController();
  const har = join(dir,'run.har'), trace = join(dir,'trace.zip');
  session = await launchBrowser('chrome',{executablePath, har, trace, timeout:'30s', locale:'fr-FR'},controller.signal);
  const {execute} = session;
  await execute({go:url});
  const first = session.page;
  assert.equal(await first.evaluate(() => navigator.language), 'fr-FR');
  await execute({type:{role:'textbox', name:'Product', value:'dress'}});
  await execute({action:'click',locators:[{by:'id',value:'missing'},{by:'xpath',value:'//button'}]});
  assert.equal(await execute({read:'output'}),'dress');
  await execute({assertText:{css:'output',expected:'dress'}});
  assert.equal(await execute({storeValue:{by:'name',value:'productName'}}),'dress');
  assert.equal(await execute({read:{css:'b'}}),'Shadow');
  await execute({switchFrame:'name=inner'});
  assert.equal(await execute({storeText:'h1'}),'Inside');
  await execute({switchFrame:'default'});
  await execute({setCookie:{cookie:'shop',value:'cookie-value'}});
  assert.equal(await execute({storeCookie:'shop'}),'cookie-value');
  await execute({openWindow:'/next'});
  assert.notEqual(session.page,first);
  await execute({assertTitle:'Shop'});
  await execute({closeWindow:true});
  assert.equal(session.page,first);
  await assert.rejects(execute({typeSecret:{css:'#missing',value:'masked-value',timeout:'100ms'}}),error =>
    /typeSecret/.test(error.message) && !error.message.includes('masked-value'));
  await assert.rejects(execute({go:'javascript:alert("bad")'}), /navigation/);
  await assert.rejects(execute({click:{css:'input', role:'textbox'}}), /selector/);
  await assert.rejects(execute({notAnAction:true}),/Unsupported/);
  await assert.rejects(execute({assertValue:{css:'input',expected:'wrong',timeout:'50ms'}}),{name:'AssertionError'});
  const pending = execute({waitFor:{css:'#never',condition:'present'}});
  controller.abort();
  await assert.rejects(pending);
  await session.close();
  assert.ok(first.isClosed());
  for (const file of [har,trace]) assert.ok((await stat(file)).size > 0);
});

test('remote clients keep independent contexts and closing a session leaves its peer alive', native, async t => {
  const server = await chromium.launchServer({executablePath,headless:true});
  t.after(() => server.close());
  const options = {wsEndpoint:server.wsEndpoint()};
  const first = await launchBrowser('chromium',options,new AbortController().signal);
  t.after(() => first.close());
  const second = await launchBrowser('chromium',options,new AbortController().signal);
  t.after(() => second.close());
  await first.execute({setCookie:{cookie:'isolated',value:'first',url:'https://shop.example/'}});
  assert.equal((await first.page.context().cookies())[0].value,'first');
  assert.deepEqual(await second.page.context().cookies(),[]);
  await first.close();
  await second.page.setContent('<button>Ok</button>');
  await second.execute({hover:{role:'button',name:'Ok'}});
  await second.execute({press:{css:'button',key:'Enter'}});
  await second.execute({wait:{text:'Ok'}});
  assert.equal(await second.execute({read:'button'}),'Ok');
});

test('browser headers apply to first-party requests and never escape through redirects', native, async t => {
  const received = [];
  async function serve(handler) {
    const server = createServer((req,res) => {
      received.push([req.url,req.headers['x-secret']]);
      handler(req,res);
    });
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    t.after(() => server.close());
    return 'http://127.0.0.1:' + server.address().port;
  }
  const other = await serve((_,res) => res.end('external'));
  const root = await serve((req,res) => {
    if (req.url === '/redirect') {
      res.writeHead(302, {location:other + '/external'});
      return res.end();
    }
    res.setHeader('content-type','text/html');
    res.end('<title>First</title><script src="/local"></script>');
  });
  const session = await launchBrowser('chrome',{executablePath},new AbortController().signal);
  t.after(() => session.close());
  await session.setHeaders({'X-Secret':'first'});
  await session.execute({go:root});
  await session.setHeaders({'X-Secret':'second'});
  await session.execute({go:root+'/redirect'});
  await session.setHeaders({});
  await session.execute({go:root+'/clear'});
  assert.deepEqual(received.filter(([url]) => url!=='/favicon.ico'),[
    ['/','first'], ['/local','first'], ['/redirect','second'], ['/external',undefined], ['/clear',undefined], ['/local',undefined]
  ]);
});

test('browser matrix inherits names and rejects duplicate channels and incompatible devices offline',async()=>{
  const {parseProject}=await import('../dist/journey/project.js');
  const matrix=(browser,options,override)=>parseProject(JSON.stringify({
    browser,scenarios:{shop:{steps:[{go:'https://example.invalid'}],...options}}
  }),join(process.cwd(),'plan.yaml'),undefined,override).plans[0].browsers;
  for(const browser of ['firefox',{name:'firefox',headless:true}]){
    const settings={browser:{viewport:{width:720,height:800}}};
    assert.deepEqual(matrix(browser,settings),['firefox']);
    assert.deepEqual(matrix(browser,{browser:{name:'webkit'}}),['webkit']);
    assert.deepEqual(matrix(browser,settings,['chrome']),['chrome']);
    assert.throws(()=>matrix(browser,{browser:{device:'iPhone 13'}}),/Firefox.*mobile/);
  }
  for(const browsers of [['Edge','msedge'],['Chrome','chrome']])
    assert.throws(()=>matrix('chrome',{browsers}),/distinct browser/);
  assert.throws(()=>matrix({cdp:'http://127.0.0.1:1'},{browsers:['chrome','firefox']}),/CDP/);
  assert.throws(()=>matrix({wsEndpoint:'https://example.invalid'},{}),/WebSocket/);
});

test('a short debug action timeout does not prevent Chrome starting', native, async t => {
  const session = await launchBrowser('chrome', {executablePath, timeout:'50ms'},
    new AbortController().signal, undefined, async () => {});
  t.after(() => session.close());
  await assert.rejects(session.page.locator('#missing').waitFor(), /Timeout 50ms exceeded/);
});

test('the first page does not take the blame for a slow browser start',
  {skip:native.skip||process.platform==='win32'&&'Uses a shell script as the browser',timeout:60000}, async t => {
  const dir=await mkdtemp(join(process.cwd(),'.browser-'));
  const server=createServer((_,res)=>res.setHeader('content-type','text/html').end('<h1>Shop</h1>')).listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(async()=>{server.closeAllConnections();server.close();await rm(dir,{recursive:true,force:true});});
  const slow=join(dir,'slow-chrome');
  await writeFile(slow,'#!/bin/sh\nsleep 2\nexec "'+executablePath+'" "$@"\n',{mode:0o755});
  const samples=[];
  const bundle=parseProject(JSON.stringify({version:1,browser:{executablePath:slow,timeout:'30s'},
    execution:[{executor:'browser',scenario:'shop',iterations:2}],
    scenarios:{shop:{steps:[{transaction:'Home',steps:[{go:'http://127.0.0.1:'+server.address().port+'/'}]}]}}}),join(dir,'shop.yaml'));
  await executeProject(bundle,{directory:join(dir,'results'),signal:t.signal,trustTools:true,sample:s=>samples.push(s)});
  assert.deepEqual(samples.map(s=>s.outcome),Array(4).fill('passed'));
  for(const kind of ['step','transaction']){
    const [first,second]=samples.filter(s=>s.sampleKind===kind);
    assert.ok(first.wallMs-first.elapsedMs>=2000,kind+' '+JSON.stringify(first));
    assert.equal(second.wallMs,undefined,'the second round starts no browser');
  }
});

test('browser startup timeouts identify the phase without disclosing launch or endpoint data',async t=>{
  const timeout=async()=>{throw new errors.TimeoutError('private-sentinel');};
  t.mock.method(chromium,'launch',timeout);
  t.mock.method(chromium,'connectOverCDP',timeout);
  const signal=new AbortController().signal;
  for(const [options,phase] of [[{},'launch'],[{cdp:'https://example.test/?token=private-sentinel'},'connection']]){
    await assert.rejects(launchBrowser('chrome',{...options,timeout:'2s'},signal),error=>{
      assert.match(error.message,new RegExp('chrome '+phase+' timed out after 2000 ms'));
      assert.doesNotMatch(error.message,/private-sentinel|example.test/);
      return true;
    });
  }
});
