import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { catalog, checkCompatibility, inferVersion, minimumVersion } from '../dist/schemas/index.js';

test('cloud MCP readers preserve the explicit negotiated version', () => {
  for (const { id, version } of catalog.filter(e => /^mcp-cloud-(review|status)-/.test(e.id))) {
    assert.equal(inferVersion(id, { schemaVersion: version }), version);
    assert.equal(minimumVersion(id, { schemaVersion: version }), version);
    assert.throws(() => inferVersion(id, { schemaVersion: '1.99.0' }));
  }
});

test('literal unions can widen to a string enum only with a proven superset', () => {
  const v1 = { type: 'string', const: '1.0.0' };
  const union = { anyOf: [v1, { type: 'string', const: '1.1.0' }] };
  const wider = { type: 'string', enum: ['1.0.0', '1.1.0', '1.2.0'] };
  const compare = (a, b, version = '1.2.0') => checkCompatibility(
    { properties: { schemaVersion: a } }, { properties: { schemaVersion: b } }, '1.1.0', version, 'New reader',
  );
  for (const before of [v1, union]) {
    assert.deepEqual(compare(before, wider), []);
    assert.ok(compare(before, wider, '1.1.1').length);
    assert.ok(compare(before, { ...wider, enum: ['1.1.0', '1.2.0'] }).length);
    assert.ok(compare(before, { ...wider, pattern: '^1.2' }).length);
    assert.ok(compare(before, { ...wider, type: 'number' }).length);
    assert.ok(compare({ ...before, default: '1.0.0' }, wider).length);
  }
  assert.ok(compare({ anyOf: [v1, { type: 'string' }] }, wider).length);
  assert.ok(compare({ anyOf: [v1, { const: 1 }] }, wider).length);
  assert.ok(compare(union, { ...wider, enum: ['1.0.0', '1.2.0'] }).length);
});

test('unit changes, new required keys and stale additive versions block publication', () => {
  const before = { type: 'object', properties: { duration: { type: 'integer', 'x-unit': 'ms' } } };
  const additive = { ...before, properties: { ...before.properties, detail: { type: 'string' } } };
  const compare = (next, version = '1.1.0') => checkCompatibility(before, next, '1.0.0', version, 'Update');
  assert.deepEqual(compare(additive), []);
  assert.ok(compare(additive, '1.0.0').length);
  assert.ok(compare({ ...additive, required: ['detail'] }).length);
  assert.ok(compare({ ...before, properties: { duration: { type: 'integer', 'x-unit': 's' } } }).length);
});

test('metadata must bump PATCH and version identifiers alone do not describe changes', () => {
  const before = { $id: 'urn:test:1.0.0', type: 'string' };
  const changed = { ...before, description: 'Label' };
  const compare = (schema, version) => checkCompatibility(before, { ...schema, $id: 'urn:test:' + version }, '1.0.0', version, 'Describe label');
  assert.deepEqual(compare(changed, '1.0.1'), []);
  assert.ok(compare(changed, '1.1.0').length);
  assert.ok(compare(before, '1.0.1').length);
});

test('the offline gate checks both directions of catalog, history and fixture registration', async t => {
  const root = await mkdtemp(join(tmpdir(), 'history-parity-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp('schemas', join(root, 'schemas'), { recursive: true });
  await cp('docs/schemas.md', join(root, 'docs/schemas.md'));
  const check = pattern => {
    const result = spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root], { encoding: 'utf8' });
    assert.equal(result.status, 1, result.stdout);
    assert.match(result.stderr, pattern);
  };
  const history = join(root, 'schemas/history'), fixtures = join(root, 'schemas/fixtures');
  await writeFile(join(fixtures, 'unpaired.json'), '[]');
  check(/unpaired fixture/);
  await rm(join(fixtures, 'unpaired.json'));
  for (const dir of [history, fixtures]) await cp(join(dir, 'journey-lock.json'), join(dir, 'second-copy.json'));
  check(/duplicate historical schema/);
  for (const dir of [history, fixtures]) {
    await rm(join(dir, 'second-copy.json'));
    await rm(join(dir, 'journey-lock.json'));
  }
  check(/history missing for journey-lock@1.0.0/);
});
