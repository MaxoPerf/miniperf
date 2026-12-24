// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {chmod,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {functionalExecutors} from '../dist/executors/functional.js';

// A missing runtime and an interrupted run, for every registered framework.
const suites={
  pytest:['test_a.py'],playwright:['a.spec.js'],mocha:['a.js'],newman:['a.json','{"info":{"name":"a"},"item":[]}'],
  robot:['a.robot','*** Test Cases ***\nA\n    No Operation\n'],junit:['a.jar','jar'],testng:['a.jar','jar'],
  nunit:['a.csproj'],xunit:['a.csproj'],selenium:['test_a.py'],apiritif:['test_a.py'],wdio:['wdio.conf.js','exports.config={}']
};

async function drive(t,executor,command,interrupt) {
  const dir=await mkdtemp(join(tmpdir(),'functional-matrix-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const [name,text='']=suites[executor];
  await writeFile(join(dir,name),text);
  const bin=join(dir,'bin');
  await mkdir(bin);
  const pid=join(dir,'pid');
  if(command==='sleeper') {
    command=join(bin,'sleeper');
    await writeFile(command,`#!/bin/sh\necho $$ > '${pid}'\nexec sleep 60\n`);
    await chmod(command,0o700);
  }
  const events=[], controller=new AbortController();
  const context={signal:controller.signal,emit:async event=>{events.push(event);}};
  let instance, error, interrupted=false;
  try {
    instance=await functionalExecutors[executor].create({projectDir:dir,scenario:{script:join(dir,name)},
      moduleSettings:{command,...(executor==='junit'&&{consoleJar:join(dir,name)}),
        ...(executor==='testng'&&{testngClasspath:'absent.jar',testClass:'ATest'})}},context);
    await instance.prepare(context);
    await instance.startup(context);
    if(interrupt) {
      let id;
      for(let i=0;i<500&&!id;i++) {await delay(10);id=Number(await readFile(pid,'utf8').catch(()=>''));}
      assert.ok(id,'the native process started');
      assert.equal(await instance.check(context),false);
      interrupted=true;
      controller.abort();
      await instance.shutdown(context);
      assert.throws(()=>process.kill(id,0),{code:'ESRCH'},'the native process is gone');
    }
    while(!await instance.check(context)) await delay(10);
  } catch(caught) { error=caught; }
  finally {
    await instance?.shutdown?.(context);
    await instance?.postProcess?.(context);
  }
  return {events,error,interrupted};
}
const passed=events=>events.filter(event=>event.status==='passed'||event.outcome==='passed');

test('the matrix covers every registered framework',()=>{
  assert.deepEqual(Object.keys(suites).sort(),Object.keys(functionalExecutors).sort());
});

for(const executor of Object.keys(suites)) {
  test(executor+': a missing runtime fails the run without a pass',{timeout:60000},async t=>{
    const {events,error}=await drive(t,executor,join(tmpdir(),'miniperf-absent-runtime'));
    assert.ok(error,'the run must fail');
    assert.deepEqual(passed(events),[]);
  });
  test(executor+': an interrupted run stops the native process and fails without a pass',
    {timeout:60000,skip:process.platform==='win32'&&'POSIX launcher'},async t=>{
    const {events,error,interrupted}=await drive(t,executor,'sleeper',true);
    assert.ok(interrupted,error?.message);
    assert.ok(error,'the run must fail');
    assert.ok(!(error instanceof assert.AssertionError),error.message);
    assert.deepEqual(passed(events),[]);
  });
}
