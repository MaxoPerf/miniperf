// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { cpus, tmpdir } from 'node:os';
import { functionalExecutors } from '../dist/executors/functional.js';

const pytest = process.env.MINIPERF_TEST_PYTEST ?? 'pytest';
const run = async (script) => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-py-')); const path = join(dir, 'test_cases.py');
  await writeFile(path, script);
  const events = []; const context = { signal: new AbortController().signal, emit: async e => events.push(e), reportFailure: () => {} };
  const instance = await functionalExecutors.pytest.create({ scenario: { script: path }, scenarioName: 'suite', projectDir: dir, moduleSettings: { command: pytest } }, context);
  let error;
  try { await instance.prepare(context); await instance.startup(context); while (!await instance.check(context)) await new Promise(r => setTimeout(r, 20)); }
  catch (e) { error = e; } finally { await instance.shutdown(context); await instance.postProcess(context); await rm(dir, { recursive: true, force: true }); }
  return {events, error};
};
// feature: executors/pytest
test('real pytest produces distinct passed, failed, skipped and setup-error cases', { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST to run the native pytest suite' }, async () => {
  const {events, error} = await run(`import pytest\n@pytest.fixture\ndef bad():\n    raise RuntimeError('setup')\ndef test_pass():\n    assert True\ndef test_fail():\n    assert False\n@pytest.mark.skip(reason='no')\ndef test_skip():\n    pass\ndef test_setup(bad):\n    pass\n`);
  assert.ok(error, 'failed native run must fail the lifecycle');
  const cases = events.filter(e => e.kind === 'functional-case');
  assert.deepEqual(cases.map(e => e.status).sort(), ['broken','failed','passed','skipped']);
  const observations = events.filter(e => e.kind === 'observation' || e.kind === 'replay-unclassified');
  assert.equal(observations.length, 3);
  assert.ok(observations.every(e => e.executor === 'pytest' && e.sampleKind === 'transaction' && e.scenarioId === 'suite'));
  assert.equal(events.filter(e => e.kind === 'failed-exchange').length, 0);
  assert.equal(events.filter(e => e.kind === 'replay-unclassified' && e.failureObserved === true).length, 1);
});

test('missing executable fails explicitly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-missing-')); const path = join(dir, 'test_cases.py'); await writeFile(path, 'def test_one(): pass\n');
  const context = { signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} };
  const instance = await functionalExecutors.pytest.create({ scenario: { script: path }, projectDir: dir, moduleSettings: { command: join(dir, 'missing-executable') } }, context);
  try { await instance.prepare(context); await instance.startup(context); await assert.rejects(async () => { while (!await instance.check(context)) await new Promise(r => setTimeout(r, 10)); }, /Unable to launch pytest/); }
  finally { await instance.shutdown(context); await instance.postProcess(context); await rm(dir, {recursive:true, force:true}); }
});

test('shutdown terminates an in-flight pytest process', { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST to run the native pytest suite' }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-stop-')); const path = join(dir, 'test_long.py'); const marker = join(dir, 'ready');
  await writeFile(path, `from pathlib import Path\nimport time\ndef test_slow():\n    Path(${JSON.stringify(marker)}).write_text('ready')\n    time.sleep(60)\n`);
  const context = { signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} };
  const instance = await functionalExecutors.pytest.create({ scenario: { script: path }, projectDir: dir, moduleSettings: { command: pytest } }, context);
  try {
    await instance.prepare(context); await instance.startup(context);
    const { access } = await import('node:fs/promises');
    const deadline = Date.now() + 10000;
    while (true) { try { await access(marker); break; } catch { if (Date.now() > deadline) throw new Error('test did not start'); await new Promise(r => setTimeout(r, 25)); } }
    const started = Date.now(); await instance.shutdown(context); assert.ok(Date.now() - started < 5000);
  } finally { await instance.shutdown(context); await instance.postProcess(context); await rm(dir, {recursive:true, force:true}); }
});

test('teardown failure remains visible without duplicating test observations', { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST to run the native pytest suite' }, async () => {
  const {events, error} = await run(`import pytest\n@pytest.fixture\ndef resource():\n    yield\n    raise RuntimeError('teardown failed')\ndef test_case(resource):\n    assert True\n`);
  assert.ok(error);
  const cases = events.filter(e => e.kind === 'functional-case');
  assert.equal(cases.length, 1);
  assert.equal(cases[0].status, 'broken');
  assert.equal(events.filter(e => e.kind === 'replay-unclassified' && e.failureObserved === true).length, 1);
});

test('success without a native result report fails loudly', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'functional-empty-')); const path = join(dir, 'test.py'); await writeFile(path, '');
  const context = { signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} };
  const instance = await functionalExecutors.pytest.create({ scenario: { script: path }, projectDir: dir, moduleSettings: { command: '/bin/true' } }, context);
  try { await instance.prepare(context); await instance.startup(context); await assert.rejects(async () => { while (!await instance.check(context)) await new Promise(r => setTimeout(r, 10)); }, /result report/); }
  finally { await instance.shutdown(context); await instance.postProcess(context); await rm(dir, {recursive:true, force:true}); }
});

test('real pytest observations survive LDJSON and public schema validation', { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST' }, async()=>{
 const {events,error}=await run('def test_pass(): assert True\ndef test_fail(): assert 1 == 2\n');assert.ok(error);
 const dir=await mkdtemp(join(tmpdir(),'functional-output-'));
 try {const {createRunOutput}=await import('../dist/run-output.js');const {validate}=await import('../dist/schemas/index.js');const {readFile}=await import('node:fs/promises');const output=await createRunOutput(dir,{},undefined,'local');for(const event of events)await output.accept(event);await output.finish();
  const read=async p=>(await readFile(p,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);const rows=await read(output.writer.kpiPath),errors=await read(output.writer.errorPath);assert.ok(rows.length);assert.ok(errors.length);for(const row of rows)assert.deepEqual(validate('scenario-kpi','1.0.0',row),[]);for(const row of errors)assert.deepEqual(validate('scenario-error','1.0.0',row),[]);assert.equal(output.aggregate.snapshot().knownFailures,1);assert.equal(output.aggregate.snapshot({outcome:'passed'}).count,1);assert.equal(output.aggregate.snapshot({outcome:'passed'}).knownFailures,0);assert.equal(output.aggregate.snapshot().knownFailures,1);
 }finally{await rm(dir,{recursive:true,force:true});}
});

test('native pytest runtime exception remains a known unclassified failure', {skip:!process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST'}, async()=>{
 const {events,error}=await run("def test_runtime(): raise RuntimeError('broken runtime')\n");assert.ok(error);const event=events.find(e=>e.kind==='replay-unclassified');assert.equal(event?.failureObserved,true);assert.equal(event?.outcome,'unclassified');assert.equal(events.filter(e=>e.kind==='observation' && e.outcome==='failed_assertion').length,0);
});

for (const functionalMode of [true, false]) for (const concurrency of [1, 2]) {
  const mode = functionalMode ? 'functional' : 'KPI';
  test(`pytest ${mode} mode runs both modules exactly once with ${concurrency} worker${concurrency === 1 ? '' : 's'}`, {
    skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST to run the native pytest suite',
    timeout: 30000,
  }, async t => {
    const dir = await mkdtemp(join(tmpdir(), 'pytest-workers-'));
    t.after(() => rm(dir, {recursive:true, force:true}));
    const modules = ['test_one', 'test_two'];
    for (const name of modules) {
      await writeFile(join(dir, name + '.py'), `import os, pytest
@pytest.fixture
def unavailable():
    raise RuntimeError('setup')
def test_pass():
    with open('${name}.txt','a') as f: f.write(os.getenv('PYTEST_XDIST_WORKER','local')+'\\n')
@pytest.mark.skip(reason='disabled')
def test_skip(): pass
def test_setup(unavailable): pass
`);
    }
    const events = [];
    const ctx = {signal:t.signal, emit:async e => events.push(e), reportFailure:() => {}};
    const instance = await functionalExecutors.pytest.create({
      scenario:{script:dir}, settings:{concurrency, iterations:1},
      projectDir:dir, moduleSettings:{command:pytest}, functionalMode,
    }, ctx);
    try {
      await instance.prepare(ctx);
      await instance.startup(ctx);
      const drain = async () => {
        while (!await instance.check(ctx)) await new Promise(resolve => setTimeout(resolve, 20));
      };
      if (functionalMode) {
        await drain();
        assert.deepEqual(events.filter(e => e.kind === 'diagnostic').map(e => e.nativeExitCode), [1]);
      } else {
        await assert.rejects(drain(), /pytest exited 1:/);
      }
    } finally {
      await instance.shutdown(ctx);
      await instance.postProcess(ctx);
    }
    const workers = await Promise.all(modules.map(name => readFile(join(dir, name + '.txt'), 'utf8')));
    assert.deepEqual(workers.map(id => id.trim()).sort(), concurrency === 1 ? ['local','local'] :
      cpus().length < 2 ? ['gw0','gw0'] : ['gw0','gw1']);
    // loadscope changes delivery order. Keep the module in each identity so
    // running one module twice cannot disguise a missing module.
    const cases = events.filter(e => e.kind === 'functional-case');
    assert.deepEqual(cases.map(e => [e.label, e.status]).sort(), modules.flatMap(name => [
      [name + '::test_pass', 'passed'], [name + '::test_setup', 'broken'], [name + '::test_skip', 'skipped'],
    ]));
    const samples = events.filter(e => e.kind === 'observation' || e.kind === 'replay-unclassified');
    assert.deepEqual(samples.map(e => [e.label, e.kind, e.outcome, e.failureObserved]).sort(), modules.flatMap(name => [
      [name + '::test_pass', 'observation', 'passed', undefined],
      [name + '::test_setup', 'replay-unclassified', 'unclassified', true],
    ]));
  });
}

test('reused test names and failures outside a request keep the identities and totals pytest reports',
  { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST to run the native pytest suite' }, async () => {
  const {events} = await run(`import pytest\ndef test_same():\n    pass\nclass TestA:\n    def test_same(self):\n        pass\nclass TestB:\n    def test_same(self):\n        assert 1 == 2, "books differ\\nshelf 2"\n@pytest.fixture\ndef stock():\n    assert False, "no stock"\nclass TestC:\n    def test_same(self, stock):\n        pass\n`);
  const cases = events.filter(e => e.kind === 'functional-case');
  assert.deepEqual(cases.map(e => [e.label.replace(/^[^:]*?(?=\.|::)/, 'm'), e.status]),
    [['m::test_same','passed'],['m.TestA::test_same','passed'],['m.TestB::test_same','failed'],['m.TestC::test_same','broken']]);
  assert.equal(cases[2].message, 'AssertionError: books differ\n  shelf 2\nassert 1 == 2');
  assert.match(cases[3].message, /no stock/);
  assert.deepEqual(events.filter(e => e.kind === 'observation' || e.kind === 'replay-unclassified').map(e => [e.label, e.outcome]),
    cases.map((e, i) => [e.label, ['passed','passed','failed_assertion','unclassified'][i]]));
});
