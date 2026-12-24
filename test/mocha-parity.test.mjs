// tier: e2e
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {functionalExecutors} from '../dist/executors/functional.js';
import {runSchedule} from '../dist/scheduler.js';

const command=process.env.MINIPERF_TEST_MOCHA;
const native={skip:!command && 'Set MINIPERF_TEST_MOCHA',timeout:30000};

async function fixture(t) {
  const dir=await mkdtemp(join(tmpdir(),'mocha-passes-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'cases','nested'),{recursive:true});
  await writeFile(join(dir,'cases/nested/hidden.js'),"throw Error('nested test loaded')");
  const events=[];
  const context={signal:t.signal,emit:async e=>events.push(e),reportFailure:assert.fail};
  const run=async (settings,script='cases')=>{
    const module=await functionalExecutors.mocha.create({projectDir:dir,scenario:{script},scenarioName:'shop',
      scenarioId:'s',moduleSettings:{command},settings},context);
    await runSchedule([{modules:[module]}],{context,signal:t.signal,checkIntervalMs:10});
  };
  return {dir,run,events};
}

test('repeated Mocha rejects unsupported flags, workers and budgets before startup',()=>{
  const create=(settings={},scenario={},moduleSettings={})=>functionalExecutors.mocha.create({
    scenario:{script:'test.js',...scenario},settings:{iterations:2,...settings},moduleSettings,
  },{});
  for(const settings of [{iterations:1.5},{iterations:-1},{concurrency:2},{'hold-for':-1},{'--unknown':true}])
    assert.throws(()=>create(settings));
  assert.throws(()=>create({}, {'additional-args':'--unknown'}));
  assert.throws(()=>create({}, {}, {cmdline:'--unknown'}));
});

test('Mocha repeats direct JavaScript files in one process, resets CommonJS and measures pending cases separately',native,async t=>{
  const {dir,run,events}=await fixture(t);
  await assert.rejects(run({iterations:2}),/no direct .*\.js/i);
  await writeFile(join(dir,'state.cjs'),'module.exports = {used:false}');
  await writeFile(join(dir,'cases/ignored.cjs'),"throw Error('wrong extension')");
  await writeFile(join(dir,'cases/shop.js'),`
    const assert=require('node:assert/strict');
    const state=require('../state.cjs');
    describe('orders',()=>{
      before(()=>require('node:fs').appendFileSync('witness', process.pid+'\\n'));
      it('new',()=>{assert.equal(state.used,false); state.used=true});
      it('pending');
      it('declined',()=>assert.fail('expected decline'));
    });`);
  await run({iterations:2});
  const pids=(await readFile(join(dir,'witness'),'utf8')).trim().split('\n');
  assert.equal(pids.length,2);
  assert.equal(new Set(pids).size,1);
  const cases=events.filter(e=>e.kind==='functional-case');
  assert.deepEqual(cases.map(e=>[e.iteration,e.label,e.status]),[1,2].flatMap(i=>[
    [i,'orders new','passed'],[i,'orders pending','skipped'],[i,'orders declined','failed'],
  ]));
  assert.ok(cases.every(e=>e.timestampMs>0 && e.scenarioId==='s' && e.scenarioRef==='shop'));
  assert.deepEqual(events.filter(e=>e.sampleKind).map(e=>e.outcome),['passed','failed_assertion','passed','failed_assertion']);
  assert.ok(events.some(e=>e.kind==='diagnostic' && /Total:6 Passed:2 Failed:2/.test(e.message)));
});

test('Mocha checks deadlines between complete passes and rejects missing output even on exit zero',native,async t=>{
  const {dir,run,events}=await fixture(t);
  await writeFile(join(dir,'delayed.cjs'),"it('wait',done=>setTimeout(done,85))");
  await run({'hold-for':'40ms'},'delayed.cjs');
  const rows=events.filter(e=>e.kind==='functional-case');
  assert.equal(rows.length,1);
  assert.ok(rows[0].elapsedMs>=75);
  await writeFile(join(dir,'early.cjs'),"it('exit',()=>process.exit(0))");
  await assert.rejects(run({iterations:2},'early.cjs'),/incomplete Mocha/i);
  await writeFile(join(dir,'broken.cjs'),"throw Error('loader failed')");
  await assert.rejects(run({iterations:2},'broken.cjs'),/mocha exited/i);
});

test('scheduled Mocha refuses implicit config and cannot report hook failures as completed tests',native,async t=>{
  const {dir,run}=await fixture(t);
  await writeFile(join(dir,'cases/ok.js'),"it('ok',()=>{});after(()=>{throw Error('cleanup')})");
  await assert.rejects(run({iterations:2}),/mocha exited/i);
  await writeFile(join(dir,'.mocharc.json'),'{"grep":"other"}');
  await assert.rejects(run({iterations:2}),/Mocha config files/);
});

test('native Mocha CLI preserves repeated test failures and only fails the run on a configured criterion',native,async t=>{
  const {dir}=await fixture(t);
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const exec=promisify(execFile);
  await writeFile(join(dir,'cases/shop.js'),"it('buy',()=>{});it('later');it('sold out',()=>require('node:assert').fail())");
  for(const gate of [false,true]) {
    const artifacts=join(dir,gate?'gated':'normal');
    await writeFile(join(dir,'config.json'),JSON.stringify({
      settings:{'artifacts-dir':artifacts,'check-interval':'25ms'},modules:{mocha:{command}},
      execution:[{executor:'mocha',scenario:'shop',iterations:2}],scenarios:{shop:{script:'cases'}},
      reporting:gate?[
        {module:'final-stats',dumpCsv:'stats.csv'},
        {module:'passfail',criteria:['fail>0']},
        {module:'junit-xml',filename:'cases.xml'},
        {module:'junit-xml',filename:'gates.xml',dataSource:'pass-fail'},
      ]:[],
    }));
    const result=exec(process.execPath,[cli,'-n','config.json'],{cwd:dir,signal:t.signal,timeout:14000});
    if(gate) {
      await assert.rejects(result,{code:3});
      const cases=await readFile(join(dir,'cases.xml'),'utf8');
      assert.match(cases,/tests="6" errors="0" failures="2" skipped="2"/);
      assert.equal(cases.match(/name="later"><skipped\/>/g)?.length,2);
      const gates=await readFile(join(dir,'gates.xml'),'utf8');
      assert.match(gates,/name="fail&gt;0"><error /);
      assert.doesNotMatch(gates,/sold out/);
      assert.match(await readFile(join(dir,'stats.csv'),'utf8'),/sold out/);
    }
    else {
      const {stdout,stderr}=await result;
      assert.match(stdout+stderr,/Total:6 Passed:2 Failed:2/);
    }
    const {summary}=JSON.parse((await exec(process.execPath,[cli,'inspect',artifacts],{signal:t.signal})).stdout);
    assert.equal(summary.count,4);
    assert.equal(summary.knownFailures,2);
  }
});

test('explicit ESM files reload on each scheduled Mocha pass with both bounds',native,async t=>{
  const {dir,run,events}=await fixture(t);
  await writeFile(join(dir,'suite.mjs'),"import assert from 'node:assert/strict';it('buy',()=>assert.ok(true))");
  await run({iterations:2,'hold-for':'1m'},'suite.mjs');
  assert.deepEqual(events.filter(e=>e.kind==='functional-case').map(e=>[e.iteration,e.status]),[[1,'passed'],[2,'passed']]);
});
