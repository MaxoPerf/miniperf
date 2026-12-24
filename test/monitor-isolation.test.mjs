// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dist = new URL('../dist/', import.meta.url).href;
// A real process: the test runner's own exception handlers would hide the behaviour.
function child(body) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', body], { encoding: 'utf8', timeout: 60000 });
}
const run = (directory, create, rule) => `
import { setTimeout as delay } from 'node:timers/promises';
import { readMonitors, startMonitors } from '${dist}journey/monitors.js';
const monitors = readMonitors({ lag: [{ label: 'queue', metric: 'lag', unit: 'seconds', interval: '50ms' }],
  criteria: [{ source: 'queue', metric: 'lag', ${rule} }] }, ${JSON.stringify(directory)});
const session = await startMonitors(monitors, { directory: ${JSON.stringify(directory)}, signal: new AbortController().signal,
  permissions: ['lag'], sources: { lag: { create: ${create} } } });
await delay(300);
const failure = await session.finish(false);
console.log(JSON.stringify({ exit: failure?.exitCode ?? 0, stopped: session.signal.aborted }));
`;
async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'isolation-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('a plugin that throws from a timer or drops a rejection fails its own check, not the process', async (t) => {
  for (const [name, fault] of [
    ['timer', "setTimeout(() => { throw new Error('plugin-private-detail'); }, 1)"],
    ['rejection', "void Promise.reject(new Error('plugin-private-detail'))"],
  ]) {
    const dir = await scratch(t);
    const done = child(run(dir, `() => async () => { ${fault}; return 0; }`, "above: '1s'"));
    assert.equal(done.status, 0, name + done.stderr);
    assert.deepEqual(JSON.parse(done.stdout), { exit: 3, stopped: false }, name);
    assert.match(done.stderr, /Collector alert: monitor queue\.lag threw outside a poll/);
    assert.doesNotMatch(done.stderr, /plugin-private-detail/);
    const results = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
    assert.ok(results.collectors[0].failed > 0, name);
    assert.equal(results.timeline[0].reason, 'unavailable', name);
  }
});

test('an error that is not a monitor’s still ends the process', async (t) => {
  const dir = await scratch(t);
  const done = child(run(dir, '() => async () => 0', "above: '1s'") + "setTimeout(() => { throw new Error('host fault'); }, 100);\n");
  assert.equal(done.status, 1);
  assert.match(done.stderr, /host fault/);
});

test('a stop check asks the run to stop and writes the breach to the artifacts', async (t) => {
  const dir = await scratch(t);
  const done = child(run(dir, '() => async () => 2', "'at-least': '2s', policy: 'stop'"));
  assert.deepEqual(JSON.parse(done.stdout), { exit: 3, stopped: true }, done.stderr);
  const { checks, timeline } = JSON.parse(await readFile(join(dir, 'monitor-results.json'), 'utf8'));
  assert.equal(checks[0].triggered, true);
  assert.deepEqual(
    [timeline[0].source, timeline[0].metric, timeline[0].comparison, timeline[0].threshold, timeline[0].observed, timeline[0].policy],
    ['queue', 'lag', '>=', 2, 2, 'stop'],
  );
  assert.match(done.stderr, /Monitor timeline: .*queue\.lag observed 2 seconds/);
});
