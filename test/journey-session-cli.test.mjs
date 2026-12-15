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
const miniperf=(...args)=>promisify(execFile)(process.execPath,[cli,...args],{timeout:90000});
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
