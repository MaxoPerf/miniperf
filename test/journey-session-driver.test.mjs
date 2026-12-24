// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {chromedriver,installedSessionProvider} from '../dist/journey/session-providers-local.js';
import {BrowserSessionManager} from '../dist/journey/session-provider.js';

// Real child with observable emergency exit: a broken reaper cannot pass by waiting it out.
async function fixture(t,mode){
  const dir=await mkdtemp(join(tmpdir(),'miniperf-driver-'));
  const executable=join(dir,'driver'),marker=join(dir,'pid'),emergency=join(dir,'emergency'),exited=join(dir,'exited');
  const original=process.env.MINIPERF_CHROMEDRIVER;
  t.after(async()=>{
    if(original===undefined)delete process.env.MINIPERF_CHROMEDRIVER;
    else process.env.MINIPERF_CHROMEDRIVER=original;
    await rm(dir,{recursive:true,force:true});
  });
  await writeFile(executable,`#!/usr/bin/env node
const fs=require('node:fs'),mode=${JSON.stringify(mode)};
setTimeout(()=>{fs.writeFileSync(${JSON.stringify(emergency)},'self-exit');process.exit(2);},16000).unref();
if(mode==='cancel')process.on('SIGTERM',()=>{});
if(mode==='manager')process.on('SIGTERM',()=>setTimeout(()=>{fs.writeFileSync(${JSON.stringify(exited)},'exit');process.exit(0);},300));
require('node:http').createServer((req,res)=>{
  fs.writeFileSync(${JSON.stringify(marker)},String(process.pid));
  if(mode==='close'||mode==='manager')res.end('{}');
  if(mode==='failed')process.exit(1);
}).listen(Number(process.argv[2].split('=')[1]),'127.0.0.1');
`,{mode:0o700});
  process.env.MINIPERF_CHROMEDRIVER=executable;
  return {pid:async()=>Number(await readFile(marker,'utf8').catch(()=>'')),emergency,exited};
}
const absent=async path=>assert.rejects(readFile(path),{code:'ENOENT'});
const gone=pid=>{assert.ok(pid>0);assert.throws(()=>process.kill(pid,0),{code:'ESRCH'});};

for(const mode of ['cancel','close','failed','deadline']){
  test(`local WebDriver reaps its child on ${mode}`,{skip:process.platform==='win32'&&'POSIX executable fixture',timeout:20000},async t=>{
    const f=await fixture(t,mode),controller=new AbortController();
    t.after(()=>controller.abort());
    const launch=chromedriver(controller.signal);
    if(mode==='cancel'){
      const reason=new Error('cancel during /status');
      await Promise.all([
        assert.rejects(launch,e=>e===reason),
        (async()=>{
          const deadline=AbortSignal.timeout(8000);
          while(!await f.pid())await sleep(20,undefined,{signal:deadline});
          controller.abort(reason);
        })(),
      ]);
    }else if(mode==='failed'||mode==='deadline'){
      await assert.rejects(launch,{code:'unavailable'});
    }else{
      const driver=await launch;
      await driver.close();
      await driver.close();
    }
    await absent(f.emergency);
    gone(await f.pid());
  });
}

test('manager close waits for its WebDriver child to exit',{
  skip:(process.platform==='win32'||!process.env.MINIPERF_TEST_CHROME)&&'Requires POSIX and MINIPERF_TEST_CHROME',timeout:60000,
},async t=>{
  const f=await fixture(t,'manager');
  const manager=new BrowserSessionManager([installedSessionProvider()]);
  t.after(()=>manager.closeAll());
  const session=await manager.launch('installed',{browser:'chrome',webdriver:true},new AbortController().signal);
  const pid=await f.pid();
  await manager.close(session.id);
  assert.equal(await readFile(f.exited,'utf8'),'exit');
  await absent(f.emergency);
  gone(pid);
});
