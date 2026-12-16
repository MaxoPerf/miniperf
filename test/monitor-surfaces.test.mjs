import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectServer } from '../scripts/agent-tools.mjs';
import { monitorSourceRegistry, replayMonitoring } from '../dist/index.js';

const cli = new URL('../dist/cli.js', import.meta.url).pathname;
const miniperf = (cwd, ...args) =>
  new Promise((resolve) =>
    execFile(process.execPath, [cli, ...args], { cwd }, (error, stdout) => resolve({ code: error?.code ?? 0, stdout })),
  );

test('CLI, SDK and MCP agree on one monitor recording', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'monitor-surfaces-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const sample = (metric, value) => ({ service: 0, sample: { source: 'queue', metric, ts: 2, value, unit: 'milliseconds' } });
  await writeFile(
    join(root, 'monitor-replay.json'),
    JSON.stringify({
      version: 1,
      endMs: 2000,
      services: [{ module: 'monitoring', criteria: [{ source: 'queue', metric: 'lag', above: '1s' }, { source: 'queue', metric: 'soft', above: 1, policy: 'warn' }, { source: 'queue', metric: 'gone', above: 1 }] }],
      events: [sample('lag', 1001), sample('soft', 2)],
    }),
  );
  const sdk = await replayMonitoring(join(root, 'monitor-replay.json'));
  const command = await miniperf(root, 'monitor', 'replay', 'monitor-replay.json');
  assert.equal(command.code, sdk.exitCode);
  assert.deepEqual(JSON.parse(command.stdout), sdk);
  await inspectServer(root, [], async (client) => {
    const reply = await client.callTool({ name: 'monitor_replay', arguments: { path: 'monitor-replay.json' } });
    assert.deepEqual(JSON.parse(reply.content[0].text), {
      exitCode: sdk.exitCode,
      observations: sdk.observations,
      gaps: sdk.gaps,
      checks: sdk.checks.length,
      failed: sdk.checks.filter((c) => c.triggered && c.fail).length,
      warnings: sdk.checks.filter((c) => c.triggered && !c.fail).length,
      unavailable: sdk.checks.filter((c) => c.unavailable).length,
    });
  });
  const listed = await miniperf(root, 'monitor', 'sources');
  assert.deepEqual(JSON.parse(listed.stdout), await monitorSourceRegistry(root));
});
