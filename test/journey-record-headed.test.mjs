// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {promisify} from 'node:util';
import {launchBrowser} from '../dist/journey/browser.js';
import {readProject} from '../dist/journey/project.js';
import {recordPage} from '../dist/journey/record.js';
import {interpolate} from '../dist/journey/variables.js';

// A person at a headed window: keys go through the X server, not through Playwright.
const chrome=process.env.MINIPERF_TEST_CHROME;
const type=(...keys)=>promisify(execFile)('python3',['-I','-c',`
import ctypes,sys,time
x=ctypes.CDLL('libX11.so.6');xt=ctypes.CDLL('libXtst.so.6')
x.XOpenDisplay.restype=ctypes.c_void_p;x.XStringToKeysym.restype=ctypes.c_ulong
x.XKeysymToKeycode.argtypes=[ctypes.c_void_p,ctypes.c_ulong]
d=ctypes.c_void_p(x.XOpenDisplay(None))
for name in sys.argv[1:]:
    code=x.XKeysymToKeycode(d,x.XStringToKeysym(name.encode()))
    for down in (1,0):
        xt.XTestFakeKeyEvent(d,code,down,0);x.XFlush(d);time.sleep(0.05)
`,...keys]);

// Needs a display, such as under xvfb-run, so it is listed only where one exists.
if(chrome&&process.env.DISPLAY) test('headed recording saves what a person answers in native dialogs and the color picker',{timeout:90000},async t=>{
  const server=createServer((req,res)=>{res.setHeader('content-type','text/html');res.end(`<input type=color id=color value="#000000">
    <button id=ask onclick="this.textContent='got '+confirm('sure?')">Ask</button>
    <button id=name onclick="this.textContent='hello '+prompt('name?')">Name</button>`);});
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  const dir=await mkdtemp(join(process.cwd(),'.record-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const launch=async headless=>{
    const session=await launchBrowser('chrome',{headless,executablePath:chrome},new AbortController().signal);
    t.after(()=>session.close());
    return session;
  };
  const url='http://127.0.0.1:'+server.address().port+'/';
  const {page}=await launch(false);
  const recording=await recordPage(page,url);
  const state=p=>p.evaluate(()=>[document.querySelector('#color').value,document.querySelector('#ask').textContent,
    document.querySelector('#name').textContent]);
  // The click returns only once the person has answered.
  for(const [selector,keys] of [['#ask',['Return']],['#name',['A','d','a','Return']]]) {
    const clicked=page.locator(selector).click();
    await sleep(1000);
    await type(...keys);
    await clicked;
  }
  await page.locator('#color').click();
  await sleep(1000);
  // The arrow keys move through the colors in Chrome's own picker.
  await type('Up','Up','Up','Return');
  await sleep(1000);
  const recorded=await state(page);
  t.diagnostic(JSON.stringify(recorded));
  assert.equal(recorded[1],'got true');
  assert.match(recorded[2],/^hello ada$/i);
  assert.notEqual(recorded[0],'#000000','the picker did not change the color');
  const file=join(dir,'headed.yaml');
  await recording.save(file);
  const {plans:[{steps}]}=readProject(file);
  const replay=await launch(true);
  for(const step of steps) await replay.execute(interpolate(step,{}));
  assert.deepEqual(await state(replay.page),recorded);
});
