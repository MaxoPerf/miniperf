// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMonitoringService } from '../dist/services/monitoring.js';

const cli = new URL('../dist/cli.js', import.meta.url).pathname;
const miniperf = (cwd, ...args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [cli, ...args], { cwd, timeout: 30000 }, (error, stdout, stderr) => resolve({ code: error?.code ?? 0, output: stdout + stderr })),
  );

test('planning, inspecting and an ungranted run never execute a command monitor', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-noexec-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, 'ran');
  await writeFile(
    join(dir, 'shop.yaml'),
    JSON.stringify({
      version: 1,
      execution: [{ scenario: 'shop', executor: 'http' }],
      scenarios: { shop: { steps: [{ request: { url: 'http://127.0.0.1:1/' } }] } },
      monitors: { command: [{ label: 'queue', metric: 'lag', command: ['/usr/bin/touch', marker] }] },
    }),
  );
  for (const args of [['plan', 'shop.yaml'], ['project', 'pack', 'shop.yaml']]) {
    const result = await miniperf(dir, ...args);
    assert.equal(result.code, 0, args.join(' ') + ': ' + result.output);
    assert.equal(existsSync(marker), false, args.join(' '));
  }
  const refused = await miniperf(dir, 'run', 'shop.yaml', '--frozen', '--output', 'out');
  assert.notEqual(refused.code, 0);
  assert.match(refused.output, /--allow-monitor command/);
  assert.equal(existsSync(marker), false);
});

test('an SSH monitor without a host is refused, never run on this machine', { skip: process.platform === 'win32' }, async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'monitor-nossh-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const marker = join(dir, 'ran');
  assert.throws(
    () =>
      createMonitoringService(
        { ssh: [{ label: 'queue', metric: 'lag', command: ['/usr/bin/touch', marker] }] },
        { artifactsDir: dir, onMonitoring: () => {}, monitorPermissions: ['ssh', 'command'] },
      ),
    /SSH/,
  );
  assert.equal(existsSync(marker), false);
});

test('one monitoring block is bounded to 256 query loops', () => {
  const rows = (n) => Array.from({ length: n }, (_, i) => ({ label: 'q' + i, metric: 'lag', endpoint: 'http://127.0.0.1:1', query: 'up' }));
  const options = { artifactsDir: '.', onMonitoring: () => {} };
  assert.ok(createMonitoringService({ prometheus: rows(256) }, options));
  assert.throws(() => createMonitoringService({ prometheus: rows(257) }, options), /up to 256 signals/);
});
