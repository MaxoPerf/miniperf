// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import {chmod,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {functionalExecutors} from '../dist/executors/functional.js';

// Stands in for pytest: one passed transaction, and a log line for the process start.
const launcher=log=>`#!${process.execPath}
const fs=require('fs'),path=require('path');
const script=process.argv.find(arg=>arg.endsWith('test_generated.py'));
fs.appendFileSync(${JSON.stringify(log)},Date.now()+'\\n');
const now=Date.now();
fs.writeFileSync(path.join(path.dirname(script),'transactions.ldjson'),
  JSON.stringify({index:0,label:'Open',start:now,end:now+1,elapsed:1,assertion:false,error:null})+'\\n');
`;

async function run(t,scenario,load,moduleSettings) {
  const dir=await mkdtemp(join(tmpdir(),'selenium-load-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[];
  const context={signal:new AbortController().signal,emit:async event=>{events.push(event);}};
  const log=join(dir,'starts');
  await writeFile(join(dir,'test_suite.py'),'def test_ok():\n    pass\n');
  await writeFile(join(dir,'launcher'),launcher(log));
  await chmod(join(dir,'launcher'),0o700);
  const instance=await functionalExecutors.selenium.create({projectDir:dir,captureErrorBodies:false,
    scenario:scenario(dir),settings:load,moduleSettings:moduleSettings ?? {command:join(dir,'launcher')}},context);
  const began=Date.now();
  await instance.prepare(context);
  try {
    await instance.startup(context);
    while(!await instance.check(context)) await delay(20);
  } finally {
    await instance.shutdown(context);
    await instance.postProcess?.(context);
  }
  const starts=async()=>(await readFile(log,'utf8')).trim().split('\n').map(Number);
  return {dir,events,began,starts};
}
const generated=()=>({requests:[{label:'Open',url:'http://127.0.0.1:1/'}]});
const passed=events=>events.filter(event=>event.kind==='functional-case').length;

test('generated Selenium journeys run every iteration for every user',async t=>{
  const {starts,events}=await run(t,generated,{concurrency:2,iterations:3});
  assert.equal((await starts()).length,6);
  assert.equal(passed(events),6);
});

test('generated Selenium journeys repeat until hold-for ends',async t=>{
  const {starts,began}=await run(t,generated,{'hold-for':'1s'});
  const times=await starts();
  assert.ok(times.length>1,'one journey does not fill the hold period');
  assert.ok(times.at(-1)-began<2000);
});

for(const [name,load] of [
  ['one iteration',{iterations:1,'hold-for':'30s'}],
  ['one user and one iteration',{concurrency:1,iterations:1,'hold-for':'30s'}]
]) {
  test('a held journey with '+name+' runs once',async t=>{
    const {starts}=await run(t,generated,load);
    assert.equal((await starts()).length,1);
  });
}

test('generated Selenium users start across the ramp-up period',async t=>{
  const {starts}=await run(t,generated,{concurrency:2,'ramp-up':'2s'});
  const [first,second]=await starts();
  assert.ok(second-first>=800,'second user started after '+(second-first)+' ms');
});

test('data sources stop a held journey when the rows run out',async t=>{
  const scenario=dir=>({...generated(),'data-sources':[{path:join(dir,'test_suite.py'),'variable-names':'line',loop:false,delimiter:','}]});
  const {starts}=await run(t,scenario,{concurrency:2,'hold-for':'30s'});
  assert.equal((await starts()).length,2); // the suite file has two lines
});

test('Selenium still rejects load settings it cannot schedule',async t=>{
  for(const load of [{throughput:5},{steps:2},{concurrency:-1},{iterations:1.5},{iterations:0},{concurrency:'2'}])
    await assert.rejects(run(t,generated,load),/unsupported execution setting/,JSON.stringify(load));
});

test('a Python suite run by the pytest runner rejects the load loop settings',async t=>{
  const suite=dir=>({script:join(dir,'test_suite.py')});
  for(const load of [{iterations:2},{'ramp-up':'1s'},{'hold-for':'1s'}])
    await assert.rejects(run(t,suite,{runner:'pytest',...load}),/pytest unsupported execution setting/,JSON.stringify(load));
});

const pytest='/usr/bin/pytest';
for(const [name,load,expected] of [
  ['iterations and users',{concurrency:2,iterations:2},count=>assert.equal(count,4)],
  ['hold-for',{'hold-for':'3s'},count=>assert.ok(count>1)]
]) {
  test('a Python Selenium suite honors '+name,{skip:!existsSync(pytest) && 'requires '+pytest,timeout:60000},async t=>{
    const {events}=await run(t,dir=>({script:join(dir,'test_suite.py')}),load,{command:pytest});
    expected(passed(events));
  });
}
