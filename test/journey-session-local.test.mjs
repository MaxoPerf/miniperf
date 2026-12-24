// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readdir,readFile,rm,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {existsSync} from 'node:fs';
import {chromium,firefox,webkit} from 'playwright-core';
import {BrowserSessionManager,SessionError,installedSessionProvider,downloadedSessionProvider,attachedSessionProvider} from '@maxoperf/miniperf';
import {launchBrowser} from '../dist/journey/browser.js';

// TASK-1936 AC2/AC4: real local sessions. The browser server stands in for a remote (fleet) browser.
// MINIPERF_TEST_CHROME enables installed Chrome; Playwright builds enable the downloaded cases.
const never=new AbortController().signal;
const chrome=process.env.MINIPERF_TEST_CHROME;
const manager=()=>new BrowserSessionManager([installedSessionProvider(),downloadedSessionProvider()]);
const listening=async endpoint=>new Promise(resolve=>{
  const socket=new WebSocket(endpoint);
  socket.onopen=()=>{socket.close();resolve(true);};socket.onerror=()=>resolve(false);
});

async function target(t) {
  const server=createServer((q,res)=>{res.setHeader('content-type','text/html');res.end('<title>Target</title><button onclick="document.title=\'clicked\'">go</button>');});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>server.close());
  const dir=await mkdtemp(join(process.env.TMPDIR??tmpdir(),'sessions-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return {url:`http://127.0.0.1:${server.address().port}`,dir};
}

test('discover reports installed state, unsupported operations are refused',async()=>{
  const m=manager();
  const found=await m.discover('downloaded',never);
  assert.deepEqual(found.map(b=>b.browser),['chromium','firefox','webkit']);
  for(const b of found) assert.equal(b.installed,Boolean(b.path));
  await assert.rejects(m.launch('installed',{browser:'safari'},never),{code:'unsupported'});
  await assert.rejects(m.install('installed','chrome',never),{code:'unsupported'});
  assert.throws(()=>attachedSessionProvider('chromium','file:///x'),SessionError);
});

for(const [name,provider,browser,skip] of [
  ['installed chrome','installed','chrome',!chrome&&'Set MINIPERF_TEST_CHROME'],
  ['downloaded firefox','downloaded','firefox',process.env.MINIPERF_TEST_FIREFOX==='0'&&'Firefox disabled'],
  ['downloaded webkit','downloaded','webkit',!process.env.MINIPERF_TEST_WEBKIT&&'Set MINIPERF_TEST_WEBKIT=1'],
]) {
  test(`${name}: remote session runs steps with trace, HAR and video, then leaves nothing behind`,{skip,timeout:120000},async t=>{
    const {url,dir}=await target(t);
    const m=manager();
    t.after(()=>m.closeAll());
    const session=await m.launch(provider,{browser},never);
    assert.match(session.endpoint,/^ws:\/\/127\.0\.0\.1:/);
    await m.pause(session.id);
    assert.equal((await m.resume(session.id),m.inspect(session.id).state),'running');
    // Headless: there is no window for a person to use.
    await assert.rejects(m.takeover(session.id),{code:'unsupported'});
    const s=await launchBrowser(browser,{wsEndpoint:session.endpoint,timeout:'45s',recording:{trace:true,har:true,video:true}},never,dir);
    await s.execute({go:url});
    await s.execute({click:'button'});
    await s.execute({assertTitle:'clicked'});
    // Live preview: a frame of the running remote page.
    assert.equal(Buffer.from(await s.execute({screenshot:true})).subarray(1,4).toString(),'PNG');
    await s.close();
    const files=(await readdir(dir,{recursive:true})).filter(f=>/\.(zip|har|webm)$/.test(f));
    for(const ext of ['zip','har','webm']) assert.ok(files.some(f=>f.endsWith(ext)),`missing ${ext} in ${files}`);
    for(const f of files) assert.ok((await stat(join(dir,f))).size>0,f);
    const har=JSON.parse(await readFile(join(dir,files.find(f=>f.endsWith('har'))),'utf8'));
    assert.ok(har.log.entries.some(e=>e.request.url.startsWith(url)));
    assert.equal(await listening(session.endpoint),true);
    await m.close(session.id);
    assert.equal(await listening(session.endpoint),false,'closed session must not accept connections');
  });

  test(`${name}: lease expiry and cancellation disconnect the browser`,{skip,timeout:120000},async t=>{
    const {url}=await target(t);
    const m=manager();
    t.after(()=>m.closeAll());
    const leased=await m.launch(provider,{browser,leaseMs:8000},never);
    const s=await launchBrowser(browser,{wsEndpoint:leased.endpoint,timeout:'45s'},never);
    await s.execute({go:url});
    await sleep(Math.max(0,leased.leaseExpiresAt-Date.now())+1500);
    assert.throws(()=>m.inspect(leased.id),{code:'lease-expired'});
    // The browser may take a few seconds to exit after the lease timer fires.
    for(const end=Date.now()+20000;await listening(leased.endpoint)&&Date.now()<end;) await sleep(500);
    assert.equal(await listening(leased.endpoint),false,'expired session must not accept connections');
    await assert.rejects(s.execute({assertTitle:'Target'}),/disconnected|closed|failed/);
    await s.close().catch(()=>undefined);
    // Cancelling the journey closes its context but not a session it does not own.
    const session=await m.launch(provider,{browser},never);
    const cancel=new AbortController();
    const running=await launchBrowser(browser,{wsEndpoint:session.endpoint,timeout:'45s'},cancel.signal);
    await running.execute({go:url});
    const wait=running.execute({pauseFor:'30s'});
    cancel.abort();
    await assert.rejects(wait,{name:'AbortError'});
    await assert.rejects(running.execute({go:url}));
    assert.equal(m.inspect(session.id).state,'running');
    // Disconnect: the owner closes the session under a live journey.
    const other=await launchBrowser(browser,{wsEndpoint:session.endpoint,timeout:'45s'},never);
    await other.execute({go:url});
    // A pending pause used to expose the endpoint again after owner shutdown.
    // Close wins immediately, even while the provider is tearing the browser down.
    const pending=assert.rejects(m.pause(session.id),{code:'closed'});
    await Promise.all([pending,m.closeAll()]);
    assert.throws(()=>m.inspect(session.id),{code:'closed'});
    await assert.rejects(other.execute({assertTitle:'Target'}),/disconnected|closed|failed/);
    await other.close().catch(()=>undefined);
  });
}

test('an attached browser stays running after its session closes',{skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000},async t=>{
  const owner=manager();
  t.after(()=>owner.closeAll());
  const external=await owner.launch('installed',{browser:'chrome'},never);
  const m=new BrowserSessionManager([attachedSessionProvider('chromium',external.endpoint)]);
  const session=await m.launch('attached',{browser:'chromium'},never);
  await m.close(session.id);
  assert.equal(await listening(external.endpoint),true);
});

// Needs a display, such as under xvfb-run. Listed only where one exists, so a run that requires every test passes without it.
if(process.env.MINIPERF_TEST_CHROME&&process.env.DISPLAY) test('headed session: takeover holds automation, resume releases it',{timeout:90000},async t=>{
  const m=manager();
  t.after(()=>m.closeAll());
  const session=await m.launch('installed',{browser:'chrome',headless:false},never);
  const s=await launchBrowser('chrome',{wsEndpoint:session.endpoint,timeout:'45s'},never);
  await m.takeover(session.id);
  assert.equal(m.inspect(session.id).state,'takenOver');
  let done=false;
  const held=s.execute({go:'about:blank'}).then(()=>{done=true;});
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(done,false,'automation ran during takeover');
  await m.resume(session.id);
  await held;
  await s.close();
});

// feature: cliFlags/cdp
test('a session asked for cdp hands out a DevTools endpoint that pause also holds',{skip:!chrome,timeout:60000},async t=>{
  const m=manager();
  t.after(()=>m.closeAll());
  const session=await m.launch('installed',{browser:'chrome',cdp:true},never);
  assert.equal(session.protocols.cdp,true);
  const browser=await chromium.connectOverCDP(session.cdpEndpoint);
  const page=await browser.contexts()[0].newPage();
  await m.pause(session.id);
  let done=false;
  const held=page.evaluate(()=>1).then(value=>{done=true;return value;});
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(done,false,'a DevTools command ran while the session was paused');
  await m.resume(session.id);
  assert.equal(await held,1);
  await m.close(session.id);
  assert.equal(await listening(session.cdpEndpoint),false);
  await assert.rejects(m.launch('installed',{browser:'chrome',version:'1.0',cdp:true},never),{code:'unavailable'});
});

for(const [name,engine] of [['firefox',firefox],['webkit',webkit]]) {
  test(name+': pause holds a session until resume, takeover needs a window and there is no cdp',
    {skip:!existsSync(engine.executablePath())&&`Playwright ${name} is not installed`,timeout:90000},async t=>{
    const m=new BrowserSessionManager([downloadedSessionProvider()]);
    t.after(()=>m.closeAll());
    await assert.rejects(m.launch('downloaded',{browser:name,cdp:true},never),{code:'unsupported'});
    const session=await m.launch('downloaded',{browser:name},never);
    assert.deepEqual(session.protocols,{playwright:true,cdp:false,webdriver:false});
    const browser=await engine.connect(session.endpoint);
    const page=await browser.newPage();
    await assert.rejects(m.takeover(session.id),{code:'unsupported'});
    await m.pause(session.id);
    let done=false;
    const held=page.evaluate(()=>1).then(value=>{done=true;return value;});
    await new Promise(resolve=>setTimeout(resolve,1000));
    assert.equal(done,false,'a command ran while the session was paused');
    await m.resume(session.id);
    assert.equal(await held,1);
  });
}

const driver=process.env.MINIPERF_CHROMEDRIVER;
// feature: cliFlags/webdriver
test('a session asked for webdriver attaches a WebDriver client to the same browser, and pause holds it',
  {skip:!(chrome&&driver)&&'Set MINIPERF_TEST_CHROME and MINIPERF_CHROMEDRIVER',timeout:90000},async t=>{
  const {url}=await target(t);
  const m=manager();
  t.after(()=>m.closeAll());
  const session=await m.launch('installed',{browser:'chrome',webdriver:true},never);
  assert.deepEqual(session.protocols,{playwright:true,cdp:true,webdriver:true});
  const call=async(method,path,body)=>{
    const response=await fetch(session.webdriver.endpoint+path,{method,...(body?{body:JSON.stringify(body),headers:{'content-type':'application/json'}}:{})});
    const {value}=await response.json();
    assert.equal(response.status,200,JSON.stringify(value));
    return value;
  };
  const browser=await chromium.connectOverCDP(session.cdpEndpoint);
  const page=await browser.contexts()[0].newPage();
  await page.goto(url);
  const {sessionId}=await call('POST','session',{capabilities:{alwaysMatch:session.webdriver.capabilities}});
  const handles=await call('GET',`session/${sessionId}/window/handles`);
  const titles=[];
  for(const handle of handles){await call('POST',`session/${sessionId}/window`,{handle});titles.push(await call('GET',`session/${sessionId}/title`));}
  assert.ok(titles.includes('Target'),'WebDriver does not see the page Playwright opened: '+titles);
  await m.pause(session.id);
  let done=false;
  const held=call('GET',`session/${sessionId}/title`).then(value=>{done=true;return value;});
  await sleep(1000);
  assert.equal(done,false,'a WebDriver command ran while the session was paused');
  await m.resume(session.id);
  await held;
  await m.close(session.id);
  await assert.rejects(fetch(session.webdriver.endpoint+'status',{signal:AbortSignal.timeout(5000)}));
});

test('webdriver is refused where there is no driver path, and a missing driver leaves no browser behind',{skip:!chrome&&'Set MINIPERF_TEST_CHROME',timeout:60000},async t=>{
  const m=manager();
  t.after(()=>m.closeAll());
  await assert.rejects(m.launch('downloaded',{browser:'firefox',webdriver:true},never),{code:existsSync(firefox.executablePath())?'unsupported':'unavailable'});
  const previous=process.env.MINIPERF_CHROMEDRIVER;
  t.after(()=>{if(previous===undefined) delete process.env.MINIPERF_CHROMEDRIVER;else process.env.MINIPERF_CHROMEDRIVER=previous;});
  process.env.MINIPERF_CHROMEDRIVER='/nonexistent/chromedriver';
  await assert.rejects(m.launch('installed',{browser:'chrome',webdriver:true},never),{code:'unavailable'});
});

// A headed Firefox or WebKit window under takeover, listed only where there is a display and the build.
for(const [name,engine] of [['firefox',firefox],['webkit',webkit]]) {
  if(process.env.DISPLAY&&existsSync(engine.executablePath())) test(`headed ${name} session: takeover holds automation, resume releases it`,{timeout:90000},async t=>{
    const m=new BrowserSessionManager([downloadedSessionProvider()]);
    t.after(()=>m.closeAll());
    const session=await m.launch('downloaded',{browser:name,headless:false},never);
    const browser=await engine.connect(session.endpoint);
    const page=await browser.newPage();
    await m.takeover(session.id);
    assert.equal(m.inspect(session.id).state,'takenOver');
    let done=false;
    const held=page.evaluate(()=>1).then(value=>{done=true;return value;});
    await sleep(1000);
    assert.equal(done,false,'automation ran during takeover');
    await m.resume(session.id);
    assert.equal(await held,1);
  });
}
