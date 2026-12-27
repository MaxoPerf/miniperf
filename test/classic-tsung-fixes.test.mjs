// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {classicExecutors} from '../dist/executors/classic.js';

async function fixture(t) {
  const dir=await mkdtemp(join(process.env.MINIPERF_QUAL_TMP??tmpdir(),'tsung-fix-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const events=[];
  const ctx={signal:t.signal,emit:async e=>events.push(e),reportFailure:()=>{}};
  const prepare=async (scenario,load={})=>{
    const task=classicExecutors.tsung.create({scenarioId:'s',projectDir:dir,artifactsDir:dir,'hold-for':'10s',...load,scenario},ctx);
    await task.prepare(ctx);
    return task;
  };
  // A stand-in program: it starts three users, reports one dump record and the given statistics lines.
  const fake=async (stats='')=>{
    const path=join(dir,'fake-'+Math.random().toString(16).slice(2)+'.mjs');
    await writeFile(path,`#!/usr/bin/env node
import {mkdirSync,writeFileSync} from 'node:fs';
mkdirSync('logs/session',{recursive:true});
writeFileSync('logs/session/tsung.log','stats: users_count 3 3\\n${stats}');
writeFileSync('logs/session/tsung-1.dump','1797258305.444039;<0.175.0>;1;get;127.0.0.1;/ok;200;124;10.752;-;;;\\n');
`,{mode:0o700});
    return path;
  };
  const run=async task=>{
    await task.startup(ctx);
    try{while(!await task.check(ctx))await new Promise(r=>setTimeout(r,10));}finally{await task.shutdown(ctx);}
  };
  return {dir,prepare,run,events,fake};
}

const phase=/<load([^>]*)><arrivalphase phase="1" duration="(\d+)"/;

// feature: executors/tsung
test('Tsung accepts a request label and a ramp-up that only extends the time limit',async t=>{
  const {prepare}=await fixture(t);
  const url='http://example.test/ok';
  const load={concurrency:4,'ramp-up':'5s'};
  let xml=await readFile((await prepare({requests:[{url,label:'home'}]},load)).file,'utf8');
  assert.deepEqual(phase.exec(xml).slice(1),[' duration="25" unit="second"','10']);
  xml=await readFile((await prepare({requests:[url]},{...load,'ramp-up':'0s'})).file,'utf8');
  assert.deepEqual(phase.exec(xml).slice(1),[' duration="20" unit="second"','10']);
  xml=await readFile((await prepare({requests:[url]},{concurrency:4})).file,'utf8');
  assert.deepEqual(phase.exec(xml).slice(1),['','10']);
  await assert.rejects(prepare({requests:[url]},{...load,'ramp-up':'1500ms'}),/ramp-up/);
});

// feature: executors/tsung
test('a ramp-up alone rewrites a native load section',async t=>{
  const {prepare,dir}=await fixture(t);
  await writeFile(join(dir,'n.xml'),'<?xml version="1.0"?><tsung dumptraffic="protocol" backend="text"><clients/><servers/><load><arrivalphase duration="9"/></load><sessions/></tsung>');
  const xml=await readFile((await prepare({script:'n.xml'},{'ramp-up':'2s','hold-for':'4s'})).file,'utf8');
  assert.deepEqual(phase.exec(xml).slice(1),[' duration="16" unit="second"','4']);
});

// feature: executors/tsung
test('under a ramp-up a lower record count is accepted unless Tsung reported errors',{skip:process.platform==='win32'},async t=>{
  const {prepare,run,fake}=await fixture(t);
  const scenario={requests:['http://example.test/ok']};
  const ok=await prepare(scenario,{'ramp-up':'1s',moduleSettings:{path:await fake()}});
  await run(ok);
  await assert.rejects(async()=>run(await prepare(scenario,{moduleSettings:{path:await fake()}})),/expected 3 protocol records.*found 1/i);
  for(const line of ['error_timeout 1 1','error_abort_max_conn_retries 1 1','error_inet_unknown 1 1'])
    await assert.rejects(async()=>run(await prepare(scenario,{'ramp-up':'1s',moduleSettings:{path:await fake('stats: '+line+'\\n')}})),/expected 3 protocol records/i);
  await run(await prepare(scenario,{'ramp-up':'1s',moduleSettings:{path:await fake('stats: error_other 1 1\\n')}}));
});

// Tsung 1.8 leaves out the records of its last two seconds when it stops at the time limit.
// feature: executors/tsung
test('requests that Tsung answered but did not save are named in a warning',{skip:process.platform==='win32'},async t=>{
  const {prepare,run,fake,events}=await fixture(t);
  const scenario={requests:['http://example.test/ok']};
  const warnings=async stats=>{
    events.length=0;
    await run(await prepare(scenario,{'ramp-up':'1s',moduleSettings:{path:await fake(stats)}}));
    return events.filter(e=>e.kind==='diagnostic'&&e.severity==='warning').map(e=>e.message);
  };
  // The totals of the last dump count, not the sum of all dumps.
  const [warning,...more]=await warnings('stats: 200 1 1\\nstats: 200 2 3\\nstats: 404 1 1\\n');
  assert.match(warning,/at least 3 more responses than it saved.*10 seconds after hold-for and ramp-up/);
  assert.deepEqual(more,[]);
  assert.deepEqual(await warnings('stats: 100 1 1\\nstats: 200 1 1\\n'),[],'100 Continue is not a second response');
  assert.deepEqual(await warnings(''),[]);
});

// feature: executors/tsung
test('Tsung session requests are transactions, so failure criteria judge them',{skip:process.platform==='win32'},async t=>{
  const {prepare,run,fake,events}=await fixture(t);
  await run(await prepare({requests:['http://example.test/ok']},{'ramp-up':'1s',moduleSettings:{path:await fake()}}));
  const rows=events.filter(e=>e.kind==='observation');
  assert.equal(rows.length,1);
  assert.equal(rows[0].sampleKind,'transaction');
});
