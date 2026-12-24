// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdir, mkdtemp, readFile, readdir, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {chromium} from 'playwright-core';
import {launchBrowser} from '../dist/journey/browser.js';

const executablePath=process.env.MINIPERF_TEST_CHROME;
const native={skip:!executablePath && 'Set MINIPERF_TEST_CHROME to a Chrome executable',timeout:30000};
async function workspace(t) {
  const dir=await mkdtemp(join(process.cwd(),'.private-recording-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  return dir;
}

test('recording needs caller-provided storage and cannot inject a destination',async t=>{
  const dir=await workspace(t);
  const signal=new AbortController().signal;
  const launch=(options,folder)=>launchBrowser('chrome',{executablePath:'/missing',...options},signal,folder);
  await assert.rejects(launch({recording:{trace:true}}),/recording.*directory/i);
  await assert.rejects(launch({recording:{trace:'../secret'}},dir),/recording/);
  await assert.rejects(launch({recording:{'secret-key':true}},dir),e=>!e.message.includes('secret-key'));
  await assert.rejects(launch({trace:'../secret'},dir),/recording/);
  const link=join(dir,'link');
  await symlink(dir,link,'junction');
  await assert.rejects(launch({recording:{har:true}},join(link,'private-token')),
    e=>/recording/.test(e.message)&&!e.message.includes('private-token'));
  assert.deepEqual(await readdir(dir),['link']);
});

test('abort finalizes an isolated video, trace and metadata HAR exactly once',native,async t=>{
  const root=await workspace(t);
  const server=createServer((_,res)=>{
    res.setHeader('content-type','text/html');
    res.setHeader('set-cookie','session=cookie-secret');
    res.end('<title>Product</title><p>body-secret</p>');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  t.after(()=>server.close());
  const controller=new AbortController();
  const dir=join(root,'user-1');
  const session=await launchBrowser('chrome',{executablePath,recording:{video:true,trace:true,har:true}},controller.signal,dir);
  t.after(()=>session.close());
  const url='http://127.0.0.1:'+server.address().port+'/item';
  await session.page.setExtraHTTPHeaders({authorization:'Bearer header-secret'});
  await session.execute({go:url+'?code=query-secret'});
  await session.execute({assertTitle:'Product'});
  controller.abort();
  const close=session.close();
  assert.equal(session.close(),close);
  await close;
  assert.ok(session.page.isClosed());
  const [name]=await readdir(dir);
  const folder=join(dir,name);
  assert.match(name,/^session-/);
  if(process.platform!=='win32') assert.equal((await stat(folder)).mode&0o077,0);
  const files=await readdir(folder);
  assert.equal(files.length,3);
  assert.equal((await readFile(join(folder,files.find(f=>f.endsWith('.webm'))))).subarray(0,4).toString('hex'),'1a45dfa3');
  assert.equal((await readFile(join(folder,'trace.zip'))).subarray(0,2).toString(),'PK');
  const raw=await readFile(join(folder,'network.har'),'utf8');
  assert.doesNotMatch(raw,/body-secret|header-secret|cookie-secret|query-secret/);
  assert.ok(JSON.parse(raw).log.entries.some(e=>e.request.url===url&&e.response.status===200));
});

test('recording defaults off, repeated runs never overwrite, failed close hides file paths',native,async t=>{
  const dir=await workspace(t);
  const signal=new AbortController().signal;
  const launch=recording=>launchBrowser('chrome',{executablePath,recording},signal,dir);
  const disabled=await launch(undefined);
  await disabled.close();
  assert.deepEqual(await readdir(dir),[]);
  for(let i=0;i<2;i++) {
    const session=await launch({trace:true});
    await session.close();
  }
  const names=await readdir(dir);
  assert.equal(names.length,2);
  for(const name of names) assert.deepEqual(await readdir(join(dir,name)),['trace.zip']);
  const session=await launch({trace:true});
  const fresh=(await readdir(dir)).find(name=>!names.includes(name));
  const sentinel=join(dir,'sentinel');
  await writeFile(sentinel,'unchanged');
  if(process.platform==='win32') await mkdir(join(dir,fresh,'trace.zip'));
  else await symlink(sentinel,join(dir,fresh,'trace.zip'));
  await assert.rejects(session.close(),error=>/recording/.test(error.message)&&!error.message.includes(dir));
  assert.ok(session.page.isClosed());
  assert.equal(await readFile(sentinel,'utf8'),'unchanged');
});

test('remote Playwright sessions save locally before disconnecting',native,async t=>{
  const dir=await workspace(t);
  const remote=await chromium.launchServer({executablePath,headless:true});
  t.after(()=>remote.close());
  const session=await launchBrowser('chromium',{
    wsEndpoint:remote.wsEndpoint(), recording:{video:true,trace:true,har:true}
  },new AbortController().signal,dir);
  try {
    await session.page.setContent('<title>Product</title>');
    await session.execute({assertTitle:'Product'});
  } finally { await session.close(); }
  const [name]=await readdir(dir);
  const files=await readdir(join(dir,name));
  assert.equal(files.length,3);
  assert.ok(files.some(f=>f.endsWith('.webm')));
  assert.ok(files.includes('trace.zip'));
  assert.ok(files.includes('network.har'));
});

test('named screenshots stay in the private session and never overwrite files',native,async t=>{
  const dir=await workspace(t);
  const signal=new AbortController().signal;
  const session=await launchBrowser('chrome',{executablePath},signal,dir);
  t.after(()=>session.close());
  for(const path of ['../file.png','nested/image.png','D:\\test.jpg','.','a.txt','NUL.png']) {
    await assert.rejects(session.execute({screenshot:path}),/screenshot/);
  }
  assert.deepEqual(await readdir(dir),[]);
  await session.execute({screenshot:{name:'first.png',fullPage:true}});
  await session.execute({screenshot:{path:'second.jpg'}});
  await assert.rejects(session.execute({screenshot:'first.png'}),/already exists/);
  const [name]=await readdir(dir);
  const folder=join(dir,name);
  assert.deepEqual((await readdir(folder)).sort(),['first.png','second.jpg']);
  assert.equal((await readFile(join(folder,'first.png'))).subarray(1,4).toString(),'PNG');
  assert.equal((await readFile(join(folder,'second.jpg'))).subarray(0,2).toString('hex'),'ffd8');
  await session.close();
  const untrusted=await launchBrowser('chrome',{executablePath},signal);
  t.after(()=>untrusted.close());
  await assert.rejects(untrusted.execute({screenshot:join(dir,'outside.png')}),/trusted/);
  assert.ok(Buffer.isBuffer(await untrusted.execute({screenshot:true})));
  assert.deepEqual(await readdir(dir),[name]);
});

test('failed remote sessions report lost recordings without exposing endpoint or leaving partial files',native,async t=>{
  const dir=await workspace(t);
  const remote=await chromium.launchServer({executablePath,headless:true});
  t.after(()=>remote.close());
  const session=await launchBrowser('chromium',{
    wsEndpoint:remote.wsEndpoint(), recording:{trace:true,har:true}
  },new AbortController().signal,dir);
  const disconnected=once(session.page.context().browser(),'disconnected');
  await remote.close();
  await disconnected;
  await assert.rejects(session.close(),error=>/recording/.test(error.message)&&
    !error.message.includes(remote.wsEndpoint())&&!error.message.includes(dir));
  assert.deepEqual(await readdir(dir),[]);
});
