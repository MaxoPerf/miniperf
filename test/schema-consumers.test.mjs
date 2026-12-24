// tier: unit
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { CohortController } from '../dist/control.js';
import { ActiveControlRegistry } from '../dist/controls/registry.js';
import { evaluateMonitoring } from '../dist/monitor-replay.js';
import { runSession } from '../dist/session.js';
import { catalog } from '../dist/schemas/index.js';
import { gapReasons } from '../dist/services/monitoring.js';

test('monitor replay rejects a recording that violates the published schema', () => {
  assert.throws(() => evaluateMonitoring({ version: 1, endMs: -1, services: [{ module: 'monitoring', criteria: [] }], events: [] }), /Invalid monitoring/);
});

test('monitor recording schema lists every gap reason the recorder can write', () => {
  const reasons = version => catalog.find(e => e.id === 'monitor-recording' && e.version === version).schema.properties.events.items.oneOf[0].properties.gap.properties.reason.enum;
  assert.deepEqual(reasons('1.2.0'), [...gapReasons]);
  assert.deepEqual(reasons('1.1.0'), gapReasons.filter(reason => reason !== 'clock-skew'));
});

test('monitor replay accepts a recording that carries a clock-skew gap', () => {
  const recording = { version: 1, endMs: 1000, services: [{ module: 'monitoring', criteria: [{ source: 'fixture', metric: 'lag', above: 10 }] }], events: [{ service: 0, gap: { source: 'fixture', metric: 'lag', reason: 'clock-skew' } }] };
  assert.doesNotThrow(() => evaluateMonitoring(recording));
});

test('runtime rejects a compiled plan that violates the published schema', async () => {
  await assert.rejects(runSession({ version: '1.0.0', provisioning: 'local', executions: 'x', services: [], reporting: [] }, {}, { projectDir: '.' }), /Invalid compiled plan/);
});

test('control registry rejects a native registration that violates the published schema', () => {
  const registry = new ActiveControlRegistry({ runId: 'run', sessionId: 'session' });
  assert.throws(() => registry.registerNative('w', { runnerId: 'r', scenarioId: 's' }, { capabilities: [{ kind: 1 }], apply: async () => ({}) }), /Invalid or duplicate/);
});

test('cohort rejects a control command that violates the published schema', async () => {
  let release; const gate = new Promise(r => { release = r; });
  const c = new CohortController({ runId: 'run', sessionId: 'session', runnerId: 'r', scenarioId: 's', cases: [0], throughputUnit: 'iterations/s', execute: () => gate });
  c.start(1);
  const receipt = await c.command({ runId: 'run', sessionId: 'session', revision: 1, previousRevision: 0, correlationId: 'c', kind: 5 });
  release();
  assert.match(receipt.reason, /published schema/);
});

// Catalog entries nobody calls in production protect nothing. New entries must be wired, or
// listed here as documentation-only with a reason. panel-selection: the terminal never emits it.
const documentationOnly = new Set(['panel-selection', 'sample-event', 'plugin-manifest', 'inspect-summary', 'mcp-read-tool', 'external-report']);
const documentationOnlyPrefixes = ['mcp-', 'journey-', 'inference-', '-control-config', 'live-control-config'];
test('every catalog entry has a production caller or is declared documentation-only', async () => {
  const root = fileURLToPath(new URL('../src/', import.meta.url));
  const files = (await readdir(root, { recursive: true })).filter(f => f.endsWith('.ts') && !f.startsWith('schemas'));
  const source = (await Promise.all(files.map(f => readFile(root + f, 'utf8')))).join('\n');
  const unwired = [...new Set(catalog.map(e => e.id))].filter(id => !source.includes(`'${id}'`) && !source.includes(`"${id}"`) && !source.includes(`\`${id}\``));
  const undeclared = unwired.filter(id => !documentationOnly.has(id) && !documentationOnlyPrefixes.some(p => id.startsWith(p) || id.endsWith(p)));
  assert.deepEqual(undeclared, []);
});
