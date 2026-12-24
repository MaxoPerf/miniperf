// tier: e2e
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { monitorRecording } from '../dist/monitor-recording.js';
import { evaluateMonitoring } from '../dist/monitor-replay.js';
import { MonitorCriteria } from '../dist/monitor-criteria.js';
import { createSignalClient } from '../dist/services/monitor-signals.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'monitor-record-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const path = (...parts) => join(cwd, ...parts);
  function invoke(code, ...args) {
    const result = spawnSync(process.execPath, [cli, ...args], {
      cwd, env: { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH }, encoding: 'utf8', timeout: 15000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, code, result.stdout + result.stderr);
    return result;
  }
  return { path, invoke };
}

for (const [name, lag, replay, code] of [
  ['disabled by default', 999, undefined, 0],
  ['passes at the threshold', 1000, true, 0],
  ['fails above the threshold', 1001, true, 3],
  ['fails on a missing reading', null, true, 3],
]) {
  test('monitor recording ' + name, { skip: process.platform === 'win32' }, async (t) => {
    const { path, invoke } = await fixture(t);
    const command = [process.execPath, '-e', `
      require('node:fs').appendFileSync(process.argv[1], 'poll\\n');
      console.error('private-stderr');
      console.log(JSON.stringify({ reading: ${lag}, detail: 'private-response' }));
    `, path('calls'), 'private-argument'];
    const config = {
      settings: { artifactsDir: 'out' },
      execution: [{ executor: 'external-results-loader', dataFile: 'input.jtl' }],
      services: [{
        module: 'monitoring',
        ...(replay === undefined ? {} : { replay }),
        command: [{
          label: 'queue', metric: 'lag', interval: '1h', unit: 'milliseconds',
          command, field: 'reading', logging: true,
        }],
        criteria: [{ source: 'queue', metric: 'lag', above: '1s' }],
      }],
    };
    await writeFile(path('run.yaml'), stringify(config));
    await writeFile(path('input.jtl'),
      'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
    invoke(code, '-n', '--allow-monitor', 'command', 'run.yaml');
    // One poll before the workload and one after it.
    assert.equal(await readFile(path('calls'), 'utf8'), 'poll\npoll\n');
    const { verdict } = JSON.parse(await readFile(path('out', 'miniperf-verdict.json'), 'utf8'));
    assert.equal(verdict.exit_code, code);
    if (code === 3) assert.equal(verdict.reason, 'criterion_failed');
    const file = path('out', 'monitor-replay.json');
    if (!replay) {
      await assert.rejects(readFile(file), { code: 'ENOENT' });
      return;
    }
    const saved = await readFile(file, 'utf8');
    assert.doesNotMatch(saved, /private-|appendFileSync/);
    assert.ok(!saved.includes(path('calls')) && !saved.includes(process.execPath));
    const csv = await readFile(path('out', 'monitor-queue-lag.csv'), 'utf8');
    const ts = csv.split('\n')[1].split(',')[0];
    const criterion = 'Monitor queue.lag > 1s';
    const reason = lag === null ? 'evidence unavailable (collection gap: malformed)' : 'observed 1001 milliseconds at ' + ts;
    // Replay only the portable record, without a grant, workload or sibling artifacts.
    await writeFile(path('saved.json'), saved);
    for (const name of ['run.yaml', 'input.jtl', 'out']) await rm(path(name), { recursive: true });
    const run = () => invoke(code, 'monitor', 'replay', 'saved.json').stdout;
    const first = run();
    const breach = code === 3 && {
      source: 'queue', metric: 'lag', comparison: '>', threshold: 1000,
      ...(lag === null
        ? { reason: 'unavailable', detail: reason }
        : { reason: 'threshold', detail: reason, unit: 'milliseconds', ts: Number(ts), observed: 1001, since: Number(ts) }),
    };
    assert.deepEqual(JSON.parse(first), {
      exitCode: code,
      timeline: breach ? [{ name: criterion, policy: 'fail', ...breach }] : [],
      observations: lag === null ? 0 : 2,
      gaps: lag === null ? 2 : 0,
      checks: [{
        name: criterion, triggered: code === 3, fail: true, unavailable: lag === null,
        source: 'queue', metric: 'lag', policy: 'fail', ...(breach && { breach }),
        ...(code === 3 && { message: criterion + ': ' + reason }),
      }],
    });
    assert.equal(run(), first);
    assert.equal(await readFile(path('calls'), 'utf8'), 'poll\npoll\n');
  });
}

test('monitor replay rejects malformed records and a report presented as evidence', async (t) => {
  const { path, invoke } = await fixture(t);
  for (const data of ['{"private-malformed":', '{"exitCode":0,"checks":[],"observations":1,"gaps":0}']) {
    await writeFile(path('invalid.json'), data);
    const result = invoke(1, 'monitor', 'replay', 'invalid.json');
    assert.doesNotMatch(result.stdout + result.stderr, /private-malformed/);
  }
});

test('repeated declarations cannot silently opt a private monitor into recording', async () => {
  const {resolveBuiltinPlan}=await import('../dist/session.js');
  const {compilePlan}=await import('../dist/plan.js');
  for(const services of [
    [{module:'monitoring'},{module:'monitoring',replay:true}],
    [{module:'monitoring',replay:true},{module:'monitoring',replay:false}]
  ]){
    const config={services,execution:[{executor:'external-results-loader',dataFile:'input.jtl'}]};
    assert.throws(()=>resolveBuiltinPlan(compilePlan(config),config), /agree on replay/);
  }
});

test('the built-in local monitor follows the replay setting of the project', async () => {
  const {resolveBuiltinPlan}=await import('../dist/session.js');
  const {compilePlan}=await import('../dist/plan.js');
  const {defaults}=await import('../dist/defaults.js');
  const services=local=>[{module:'monitoring',local},{module:'monitoring',replay:true,command:[{label:'queue'}]}];
  const plan=local=>{
    const config={services:services(local),execution:[{executor:'external-results-loader',dataFile:'input.jtl'}]};
    return resolveBuiltinPlan(compilePlan(config),config);
  };
  assert.equal(plan(defaults.services[0].local).services[0].replay, true);
  assert.throws(()=>plan([{metrics:['cpu']}]), /agree on replay/);
});

test('replay keeps a failed whole poll for a criterion on one series', async (t) => {
  const { path } = await fixture(t);
  const criteria = [{ source: 'queue', metric: 'lag{orders}', above: 10 }];
  const recording = monitorRecording(
    { services: [{ module: 'monitoring', replay: true, criteria }] }, path('.'));
  const sample = { source: 'queue', metric: 'lag{orders}', ts: 1, value: 0, unit: 'count' };
  recording.add(0, sample);
  // A poll that fails entirely names the signal, not its series.
  recording.gap(0, 'queue', 'lag');
  recording.add(0, { ...sample, ts: 2 });
  await recording.save(2000);
  const replayed = evaluateMonitoring(JSON.parse(await readFile(path('monitor-replay.json'), 'utf8')));
  assert.equal(replayed.exitCode, 3);
  assert.equal(replayed.gaps, 1);
  assert.match(replayed.checks[0].message, /collection gap/);
});

test('live and replayed checks name why an observation is absent', async (t) => {
  const { path } = await fixture(t);
  const answers = {
    timeout: () => new Promise(() => {}),
    stale: async () => { throw Error('Monitoring sample is stale'); },
    partial: async () => { throw Error('Monitoring query returned partial data'); },
    missing: async () => { throw Error('Monitoring query returned an empty result'); },
    malformed: async () => 'many',
    none: async () => { throw Error('Monitoring query failed (HTTP 503) secret-detail'); },
  };
  for (const [reason, poll] of Object.entries(answers)) {
    const criteria = [{ source: 'queue', metric: 'lag', above: 10 }];
    const live = new MonitorCriteria([{ module: 'monitoring', criteria }], 0, assert.fail);
    const recording = monitorRecording(
      { services: [{ module: 'monitoring', replay: true, criteria }] }, path('.'));
    const warnings = [];
    const client = createSignalClient('fixture', { label: 'queue', metric: 'lag', interval: '1h', timeout: '50ms' }, {
      artifactsDir: path('.'), monitorPermissions: ['fixture'],
      monitorSources: { fixture: { create: () => poll } },
      warning: (text) => warnings.push(text),
      onMonitoring: assert.fail,
      onMonitoringGap: (source, metric, cause) => {
        recording.gap(0, source, metric, cause);
        live.gap(source, metric, 0, cause);
      },
    });
    const context = { signal: new AbortController().signal, reportFailure: assert.fail };
    await client.prepare(context);
    await client.startup(context);
    await client.shutdown(context);
    live.finish();
    await recording.save(1000);
    const replayed = evaluateMonitoring(JSON.parse(await readFile(path('monitor-replay.json'), 'utf8')));
    await rm(path('monitor-replay.json'));
    const message = live.reports()[0].message;
    assert.match(message, new RegExp(reason === 'none' ? /collection gap\)$/ : 'collection gap: ' + reason));
    assert.equal(replayed.checks[0].message, message);
    assert.doesNotMatch(message + warnings.join(), /secret-detail/);
  }
});
