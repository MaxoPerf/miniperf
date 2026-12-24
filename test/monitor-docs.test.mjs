// tier: unit
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { parse } from 'yaml';
import { MonitorCriteria } from '../dist/monitor-criteria.js';
import { signalKinds } from '../dist/services/monitor-signals.js';
import { createMonitoringService } from '../dist/services/monitoring.js';
import { workloadService } from '../dist/workload-keys.js';
import { extractWorkspaceApm } from '../dist/workspace-apm.js';

test('monitoring reference covers every source with a matching check', async () => {
  const page = await readFile(new URL('../docs/monitoring-sources.md', import.meta.url), 'utf8');
  const expected = new Set(['local', 'graphite', 'server-agent', ...signalKinds, 'lag-reader:file', 'workspace']);
  const covered = new Set();
  const versions = new Set();
  let journey = false;
  for (const [, yaml] of page.matchAll(/^```yaml\n([\s\S]*?)^```/gm)) {
    const { services, monitors } = parse(yaml);
    assert.ok(services?.length || monitors, 'Each example needs services or monitors');
    if (monitors) journey = true;
    for (const raw of monitors ? [{ module: 'monitoring', ...monitors }] : services ?? []) {
      const service = workloadService(raw);
      assert.equal(service.module, 'monitoring');
      if (service.workspace) {
        assert.equal(extractWorkspaceApm([service]).criteria.length, 1);
        covered.add('workspace');
        continue;
      }
      new MonitorCriteria([service], 0, assert.fail);
      for (const kind of expected) {
        for (const row of service[kind] ?? []) {
          assert.ok(service.criteria.some(check => check.source === row.label &&
            (check.metric === row.metric || row.metrics?.includes(check.metric))), kind);
          covered.add(kind);
          if (kind === 'influxdb') versions.add(row.version);
        }
      }
      // Construct collectors without starting them, loading plugins or contacting providers.
      if (!service['lag-reader:file'] && !(process.platform === 'win32' && (service.command || service.ssh))) {
        createMonitoringService(service, {
          artifactsDir: '.', monitorPermissions: [...signalKinds], engineLoop: () => 0, onMonitoring: assert.fail,
        });
      }
    }
  }
  assert.deepEqual(covered, expected);
  assert.deepEqual(versions, new Set([1, 2]));
  assert.ok(journey);
});
