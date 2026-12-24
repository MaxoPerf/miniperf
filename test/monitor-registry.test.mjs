// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { monitorSourceRegistry } from '../dist/monitor-registry.js';
import { createSignalClient, signalKinds } from '../dist/services/monitor-signals.js';
import { MonitorCriteria } from '../dist/monitor-criteria.js';

test('every built-in source is described and rejects a setting outside its schema', async () => {
  const { sources } = await monitorSourceRegistry(process.cwd());
  assert.deepEqual(sources.map((s) => s.id), [...signalKinds]);
  for (const { id, schema, permission } of sources) {
    assert.equal(permission, id === 'command' || id === 'ssh' ? 'explicit' : 'credential');
    for (const key of schema.required) assert.ok(schema.properties[key], id + ' ' + key);
    assert.throws(
      () => createSignalClient(id, { label: 'a', metric: 'm', 'not-a-setting': 1 }, { artifactsDir: '.', onMonitoring() {}, monitorPermissions: [id] }),
      id,
    );
  }
});

async function plugin(t, sdkVersion) {
  const root = await mkdtemp(join(tmpdir(), 'registry-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dir = join(root, 'node_modules', 'lag-plugin');
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'lag-plugin', version: '2.0.0', type: 'module', main: './index.js' }));
  const manifest = { id: 'lag', packageVersion: '2.0.0', sdkVersion, configSchema: { type: 'object', required: ['file'] }, hooks: [], sampleKinds: [], controls: [], capabilities: [] };
  await writeFile(join(dir, 'index.js'), `export default { manifest: ${JSON.stringify(manifest)}, contributions: { monitorSources: { file: { create: () => async () => 0 } } } };`);
  return root;
}

test('plugin sources are discovered by manifest, and an SDK version mismatch is refused', async (t) => {
  process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS = '1';
  t.after(() => delete process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS);
  const found = (await monitorSourceRegistry(await plugin(t, '*'), ['lag-plugin'])).sources.at(-1);
  assert.deepEqual(found, { id: 'lag:file', origin: 'plugin', version: '2.0.0', sdkVersion: '*', permission: 'explicit', schema: { type: 'object', required: ['file'] } });
  await assert.rejects(monitorSourceRegistry(await plugin(t, '^99.0.0'), ['lag-plugin']), /requires SDK \^99\.0\.0; host SDK is/);
});

// feature: workloadKeys/criteria workloadKeys/at-least workloadKeys/at-most
test('inclusive thresholds, mean windows and end checks', () => {
  const verdict = (rule, values) => {
    const criteria = new MonitorCriteria([{ module: 'monitoring', criteria: [{ source: 'q', metric: 'm', ...rule }] }], 0, () => {});
    values.forEach((value, i) => criteria.add({ source: 'q', metric: 'm', ts: i + 1, value, unit: 'count' }, 0));
    return !!criteria.finish(values.length * 1000);
  };
  assert.equal(verdict({ 'at-least': 5 }, [5]), true);
  assert.equal(verdict({ above: 5 }, [5]), false);
  assert.equal(verdict({ 'at-most': 5 }, [5]), true);
  assert.equal(verdict({ below: 5 }, [5]), false);
  assert.equal(verdict({ above: 5, window: '10s', reducer: 'mean' }, [4, 6]), false);
  assert.equal(verdict({ above: 5, window: '10s', reducer: 'max' }, [4, 6]), true);
  assert.equal(verdict({ above: 5, window: '10s', reducer: 'min' }, [4, 6]), false);
  assert.equal(verdict({ above: 5, when: 'end' }, [9, 1]), false);
  assert.equal(verdict({ above: 5, when: 'end' }, [1, 9]), true);
});
