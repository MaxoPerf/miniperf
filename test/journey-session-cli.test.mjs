import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile,spawn} from 'node:child_process';
import {once} from 'node:events';
import {createInterface} from 'node:readline';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';
import {chromium} from 'playwright-core';
import {BrowserSessionManager,attachedSessionProvider,installedSessionProvider} from '@maxoperf/miniperf';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
// The installer also deletes browsers in the shared cache that it does not know, such as those of another Playwright version.
const env={...process.env,PLAYWRIGHT_SKIP_BROWSER_GC:'1'};
const miniperf=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:90000,env});
const chrome=!process.env.MINIPERF_TEST_CHROME&&'Set MINIPERF_TEST_CHROME';
const never=new AbortController().signal;

// feature: commands/browser cliFlags/headed
test('browser list reports each local browser and bad usage exits 2',async()=>{
  const rows=(await miniperf('browser','list')).stdout.trim().split('\n').map(line=>JSON.parse(line));
  assert.deepEqual(rows.map(r=>r.provider+':'+r.browser),['installed:chrome','installed:edge','downloaded:chromium','downloaded:firefox','downloaded:webkit']);
  await assert.rejects(miniperf('browser','serve'),{code:2});
  await assert.rejects(miniperf('browser','list','--headed'),{code:2});
});

test('browser install runs the Playwright installer and reports the build',{skip:process.env.MINIPERF_TEST_FIREFOX==='0'&&'Firefox disabled',timeout:120000},async()=>{
  const result=JSON.parse((await miniperf('browser','install','firefox')).stdout.trim().split('\n').at(-1));
  assert.equal(result.installed,true);
  assert.ok(result.path);
});

// feature: cliFlags/lease
test('browser serve hands out a usable endpoint and closes it when the lease ends',{skip:chrome,timeout:90000},async t=>{
  const child=spawn(process.execPath,[cli,'browser','serve','chrome','--lease','8s'],{stdio:['ignore','pipe','inherit']});
  t.after(()=>child.kill());
  const exited=once(child,'exit');
  const [line]=await once(createInterface({input:child.stdout}),'line');
  const {endpoint}=JSON.parse(line);
  const browser=await chromium.connect(endpoint);
  assert.ok(browser.version());
  assert.deepEqual(await exited,[0,null]);
  await assert.rejects(chromium.connect(endpoint,{timeout:5000}));
});

// feature: cliFlags/version
test('a requested version or headless option is refused, never ignored',{skip:chrome,timeout:90000},async t=>{
  const m=new BrowserSessionManager([installedSessionProvider(),attachedSessionProvider('chromium','ws://127.0.0.1:1/x')]);
  t.after(()=>m.closeAll());
  await assert.rejects(m.launch('installed',{browser:'chrome',version:'1.0'},never),{code:'unavailable',message:/version mismatch/});
  await assert.rejects(miniperf('browser','serve','chrome','--version','1.0'),{code:1,stderr:/version mismatch/});
  const session=await m.launch('installed',{browser:'chrome'},never);
  const version=(await chromium.connect(session.endpoint)).version();
  await m.launch('installed',{browser:'chrome',version},never);
  await assert.rejects(m.launch('attached',{browser:'chromium',version},never),{code:'unsupported'});
  await assert.rejects(m.launch('attached',{browser:'chromium',headless:true},never),{code:'unsupported'});
});

// feature: commands/browser
test('serve pauses and resumes a session: held commands reach the browser only after resume',{skip:chrome,timeout:90000},async t=>{
  const child=spawn(process.execPath,[cli,'browser','serve','chrome','--lease','60s'],{stdio:['pipe','pipe','pipe']});
  t.after(()=>child.kill());
  const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();
  const next=async()=>JSON.parse((await lines.next()).value);
  const errors=createInterface({input:child.stderr})[Symbol.asyncIterator]();
  const session=await next();
  assert.deepEqual(session.protocols,{playwright:true,cdp:false,webdriver:false});
  const browser=await chromium.connect(session.endpoint);
  const page=await browser.newPage();
  child.stdin.write('pause\n');
  assert.equal((await next()).state,'paused');
  let done=false;
  const held=page.evaluate(()=>1).then(value=>{done=true;return value;});
  await new Promise(resolve=>setTimeout(resolve,1000));
  assert.equal(done,false,'a command ran while the session was paused');
  child.stdin.write('takeover\n');
  assert.match((await errors.next()).value,/headless session has no window/);
  child.stdin.write('resume\n');
  assert.equal((await next()).state,'running');
  assert.equal(await held,1);
  child.stdin.write('inspect\n');
  assert.equal((await next()).id,session.id);
  const exited=once(child,'exit');
  child.stdin.write('close\n');
  assert.deepEqual(await exited,[0,null]);
});
