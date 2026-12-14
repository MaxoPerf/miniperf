import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';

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
    assert.equal(await readFile(path('calls'), 'utf8'), 'poll\n');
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
    const reason = lag === null ? 'evidence unavailable (collection gap)' : 'observed 1001 milliseconds at ' + ts;
    // Replay only the portable record, without a grant, workload or sibling artifacts.
    await writeFile(path('saved.json'), saved);
    for (const name of ['run.yaml', 'input.jtl', 'out']) await rm(path(name), { recursive: true });
    const run = () => invoke(code, 'monitor', 'replay', 'saved.json').stdout;
    const first = run();
    assert.deepEqual(JSON.parse(first), {
      exitCode: code,
      observations: lag === null ? 0 : 1,
      gaps: lag === null ? 1 : 0,
      checks: [{
        name: criterion, triggered: code === 3, fail: true, unavailable: lag === null,
        ...(code === 3 && { message: criterion + ': ' + reason }),
      }],
    });
    assert.equal(run(), first);
    assert.equal(await readFile(path('calls'), 'utf8'), 'poll\n');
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
