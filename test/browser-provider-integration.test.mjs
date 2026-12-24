// tier: integration
import {test,afterEach} from 'node:test';
import assert from 'node:assert/strict';
import {launchBrowser,cloudSessionProviders} from '../dist/journey/browser.js';
import http from 'node:http';
import {createHash} from 'node:crypto';
import {BrowserSessionManager} from '../dist/journey/session-provider.js';

// TASK-1973 SUBTASK-04: the real registry, manager and launchBrowser; only the vendor HTTP layer is mocked.
const SECRET='planted-placeholder-secret';
process.env.MP_CLOUD_KEY=`someuser:${SECRET}`;
process.env.MP_BB_KEY=`${SECRET}:proj-1`;
const realFetch=globalThis.fetch;
afterEach(()=>{globalThis.fetch=realFetch;});
const never=()=>new AbortController().signal;
const json=(status,body={})=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});
function mock(handler){const calls=[];globalThis.fetch=async(url,init)=>{calls.push({url:String(url),method:init?.method??'GET'});return handler(String(url),init);};return calls;}
const bb={provider:'browserbase',credentialsRef:'env:MP_BB_KEY',capabilities:{os:'linux'},timeout:'2s'};
const alloc=c=>c.method==='POST'&&c.url.endsWith('/v1/sessions');
const release=(calls,id)=>calls.filter(c=>c.url.includes(id)&&!alloc(c)&&c.method!=='GET');

test('I1 the registry holds all five providers with the right protocols',()=>{
  const report=new BrowserSessionManager(cloudSessionProviders).report();
  assert.deepEqual(report.map(r=>r.id).sort(),['appium','browserbase','browserstack','lambdatest','saucelabs']);
  for(const r of report) assert.equal(r.kind,'third-party');
  assert.deepEqual(Object.fromEntries(report.map(r=>[r.id,r.protocols.playwright])),
    {appium:false,browserbase:true,browserstack:true,lambdatest:true,saucelabs:false});
});

test('I2 a Playwright-capable vendor allocates, reaches the connect branch and releases once',async()=>{
  const calls=mock((url,init)=>init?.method==='POST'&&url.endsWith('/v1/sessions')?json(200,{id:'bb-1',connectUrl:'ws://127.0.0.1:1/connect'}):json(200,{}));
  await assert.rejects(launchBrowser('chromium',bb,never()),e=>{assert.ok(!e.message.includes(SECRET));return true;});
  assert.equal(calls.filter(alloc).length,1);
  assert.equal(release(calls,'bb-1').length,1,'failed connect releases the session once');
});

test('I3 WebDriver-only vendors fail a journey before any vendor call',async()=>{
  const calls=mock(()=>json(200,{}));
  for(const [provider,browser] of [['saucelabs','chrome'],['appium','chromium']])
    await assert.rejects(launchBrowser(browser,{provider,credentialsRef:'env:MP_CLOUD_KEY',timeout:'2s'},never()),e=>e.code==='capability-unsupported'&&/Playwright/.test(e.message));
  assert.equal(calls.length,0);
});

test('I4 abort after allocation releases the session once',async()=>{
  const ac=new AbortController();
  const calls=mock((url,init)=>{
    if(init?.method==='POST'&&url.endsWith('/v1/sessions')){ac.abort();return json(200,{id:'bb-2',connectUrl:'ws://127.0.0.1:1/connect'});}
    return json(200,{});
  });
  await assert.rejects(launchBrowser('chromium',bb,ac.signal));
  assert.equal(release(calls,'bb-2').length,1);
});

test('I2b browserbase connects over CDP, not the Playwright server protocol',async()=>{
  let first;
  const server=http.createServer((req,res)=>{res.statusCode=404;res.end();});
  server.on('upgrade',(req,socket)=>{
    const accept=createHash('sha1').update(req.headers['sec-websocket-key']+'258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    socket.once('data',buf=>{ // one masked client text frame; the first message names the protocol
      let len=buf[1]&0x7f,off=2;if(len===126){len=buf.readUInt16BE(2);off=4;}
      const mask=buf.subarray(off,off+4);first=Buffer.from(buf.subarray(off+4,off+4+len).map((b,i)=>b^mask[i%4])).toString();socket.destroy();
    });
  });
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try {
    mock((u,init)=>init?.method==='POST'&&u.endsWith('/v1/sessions')?json(200,{id:'bb-2',connectUrl:`ws://127.0.0.1:${server.address().port}/connect`}):json(200,{}));
    await assert.rejects(launchBrowser('chromium',bb,never()));
    assert.ok(first,'the stub received the first protocol message');
    assert.match(first,/"method":"(Browser|Target)\./,`CDP message expected, got ${first}`);
  } finally {server.close();}
});
