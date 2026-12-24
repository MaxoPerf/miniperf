// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadExecutors } from '../dist/executors/load.js';
import { runSchedule } from '../dist/scheduler.js';

test('Molotov keeps local worker settings and scenario delays through both YAML spellings', async () => {
  const { compileConfig } = await import('../dist/config.js');
  const { molotovArgs } = await import('../dist/executors/load/molotov.js');
  for (const camel of [false, true]) {
    const source = {
      execution:[{executor:'molotov', scenario:'books', concurrency:{local:3}, processes:2, delay:'7s',
        [camel ? 'rampUp' : 'ramp-up']:'1.2s', [camel ? 'holdFor' : 'hold-for']:'3500ms'}],
      scenarios:{books:{script:'books.py', [camel ? 'thinkTime' : 'think-time']:'250ms'}},
    };
    const { config } = await compileConfig(['load.yaml'], {
      readSource:async () => ({path:'load.yaml',content:JSON.stringify(source)}),
    });
    assert.deepEqual(molotovArgs(config.execution[0], config.scenarios.books), [
      '--workers','3','--processes','2','--duration','4','--ramp-up','2','--delay','0.25',
      '--use-extension=miniperf_molotov_hook',
    ]);
  }
  for (const config of [{}, {iterations:0}, {'hold-for':0}, {iterations:2, throughput:3}, {iterations:1, processes:0}])
    assert.throws(() => molotovArgs(config, {}), /Molotov|positive integer/);
  assert.throws(() => molotovArgs({iterations:1}, {'think-time':'-2s'}), /duration/);
});

test('Molotov maps scenario think time independently of launch delay and measures worker counts', {
  skip: !process.env.MINIPERF_MOLOTOV_PATH && 'Set MINIPERF_MOLOTOV_PATH to native Molotov',
  timeout: 30000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'molotov-timing-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const script = join(dir, 'timing.py');
  await writeFile(script, `import json, time
from molotov import scenario, get_context

@scenario()
async def browse(session):
    args = get_context(session).args
    with open("runs.jsonl", "a") as out:
        print(json.dumps([args.workers, args.processes, args.ramp_up, args.duration, args.delay, time.monotonic()]), file=out)
`);
  const events = [];
  const context = {signal:t.signal, reportFailure:assert.fail, emit:async e => events.push(e)};
  const module = await loadExecutors.molotov.create({
    scenarioId:'books', scenario:{script, 'think-time':'1100ms'}, projectDir:dir, artifactsDir:dir,
    concurrency:1, processes:1, iterations:2, delay:'2s', 'ramp-up':'200ms', 'hold-for':'9500ms',
  }, context);
  await runSchedule([{modules:[module]}], {context, signal:t.signal, checkIntervalMs:25});
  const runs = (await readFile(join(dir, 'runs.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(runs.map(row => row.slice(0,5)), [[1,1,1,10,1.1],[1,1,1,10,1.1]]);
  assert.ok(runs[1][5] - runs[0][5] >= 1);
  const transactions = events.filter(e => e.kind === 'observation');
  assert.deepEqual(transactions.map(e => [e.sampleKind, e.label, e.outcome, e.responseCode]), [
    ['transaction','browse','passed',undefined], ['transaction','browse','passed',undefined],
  ]);
  assert.equal(transactions[1].concurrency, 1);
  assert.ok(transactions[1].partitionId);
});

test('Molotov rejects a successful process with worker telemetry alone', {
  skip: process.platform === 'win32' && 'Requires an executable script',
  timeout: 15000,
}, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'molotov-empty-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const writer = join(dir, 'worker-only.cjs');
  await writeFile(writer, `#!${process.execPath}
if (process.argv.includes('--version')) console.log('2.6');
else require('node:fs').writeFileSync(process.env.MINIPERF_MOLOTOV_REPORT, '{"kind":"workers","workers":0}\\n');
`, {mode:0o700});
  const context = {signal:t.signal, reportFailure:assert.fail, emit:async () => {}};
  const module = await loadExecutors.molotov.create({
    scenarioId:'books', scenario:{script:writer}, projectDir:dir, artifactsDir:dir,
    iterations:1, moduleSettings:{path:writer},
  }, context);
  await assert.rejects(runSchedule([{modules:[module]}], {context, signal:t.signal, checkIntervalMs:25}),
    /Molotov completed without observations/);
});

// The two approved compatibility exceptions for the last read of a result file.
async function finalRead(t, tail) {
  const dir = await mkdtemp(join(tmpdir(), 'molotov-final-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const writer = join(dir, 'final.cjs');
  const first = JSON.stringify({kind:'transaction', label:'baseline', outcome:'passed', timestampMs:1000, elapsedMs:125});
  await writeFile(writer, `#!${process.execPath}
if (process.argv.includes('--version')) console.log('2.6');
else require('node:fs').writeFileSync(process.env.MINIPERF_MOLOTOV_REPORT, ${JSON.stringify(first + '\n')} + ${JSON.stringify(tail)});
`, {mode:0o700});
  const events = [];
  const context = {signal:t.signal, reportFailure:assert.fail, emit:async e => events.push(e)};
  const module = await loadExecutors.molotov.create({
    scenarioId:'books', scenario:{script:writer}, projectDir:dir, artifactsDir:dir,
    iterations:1, moduleSettings:{path:writer},
  }, context);
  const result = await runSchedule([{modules:[module]}], {context, signal:t.signal, checkIntervalMs:25}).then(() => null, error => error);
  return {result, labels:events.filter(e => e.kind === 'observation').map(e => e.label)};
}
test('a complete final result object without a newline is counted exactly once', {skip: process.platform === 'win32' && 'Requires an executable script', timeout: 15000}, async t => {
  const {result, labels} = await finalRead(t, JSON.stringify({kind:'transaction', label:'café', outcome:'passed', timestampMs:1200, elapsedMs:125}));
  assert.equal(result, null);
  assert.deepEqual(labels, ['baseline', 'café']);
});
test('a malformed final result tail keeps the earlier samples and fails the run', {skip: process.platform === 'win32' && 'Requires an executable script', timeout: 15000}, async t => {
  const {result, labels} = await finalRead(t, '{"type":');
  assert.match(String(result?.message), /Invalid molotov JSON result/);
  assert.deepEqual(labels, ['baseline']);
});
