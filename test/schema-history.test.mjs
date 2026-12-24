// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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
  await cp('docs/schema-fields.md', join(root, 'docs/schema-fields.md'));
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

test('the base gate rejects edits to published history and fixtures and a base without history', async t => {
  const root = await mkdtemp(join(tmpdir(), 'history-base-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp('schemas', join(root, 'schemas'), { recursive: true });
  await cp('docs/schemas.md', join(root, 'docs/schemas.md'));
  await cp('docs/schema-fields.md', join(root, 'docs/schema-fields.md'));
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'published');
  const base = git('rev-parse', 'HEAD').stdout.trim();
  const run = ref => spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root, '--base', ref], { encoding: 'utf8' });
  assert.equal(run(base).status, 0);
  for (const dir of ['history', 'fixtures']) {
    const file = join(root, 'schemas', dir, 'journey-lock.json');
    const original = await readFile(file, 'utf8');
    await writeFile(file, original + ' ');
    const result = run(base);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /immutable historical file changed/);
    await writeFile(file, original);
  }
  git('commit', '-q', '--allow-empty', '-m', 'empty');
  const rootless = git('commit-tree', '-m', 'bare', '4b825dc642cb6eb9a060e54bf8d69288fbee4904').stdout.trim();
  const empty = run(rootless);
  assert.equal(empty.status, 1);
  assert.match(empty.stderr, /holds no published schema history/);
  // The first publication may opt in; a base with history ignores the flag and stays strict.
  const first = spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root, '--base', rootless, '--allow-unpublished'], { encoding: 'utf8' });
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /first publication/);
  const file = join(root, 'schemas', 'history', 'journey-lock.json');
  const original = await readFile(file, 'utf8');
  await writeFile(file, original + ' ');
  const strict = spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root, '--base', base, '--allow-unpublished'], { encoding: 'utf8' });
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /immutable historical file changed/);
});

test('the release diff gate freezes released catalog entries and lists new releases against the base', async t => {
  const root = await mkdtemp(join(tmpdir(), 'release-diff-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  await cp('schemas', join(root, 'schemas'), { recursive: true });
  await cp('docs/schemas.md', join(root, 'docs/schemas.md'));
  await cp('docs/schema-fields.md', join(root, 'docs/schema-fields.md'));
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: root, encoding: 'utf8' });
  const file = join(root, 'schemas/catalog.json');
  const original = await readFile(file, 'utf8');
  git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'published');
  const same = git('rev-parse', 'HEAD').stdout.trim();
  const run = base => spawnSync(process.execPath, ['scripts/check-schemas.mjs', '--root', root, '--base', base], { encoding: 'utf8' });
  const ok = run(same);
  assert.equal(ok.status, 0, ok.stderr);
  assert.match(ok.stdout, /0 new release/);
  // A base whose released entry carried different changelog text means the entry was rewritten since.
  const rewritten = JSON.parse(original);
  rewritten[0].changes += ' (older wording)';
  await writeFile(file, JSON.stringify(rewritten, null, 2) + '\n');
  git('commit', '-qam', 'older');
  const older = git('rev-parse', 'HEAD').stdout.trim();
  await writeFile(file, original);
  const rewrittenRun = run(older);
  assert.equal(rewrittenRun.status, 1);
  assert.match(rewrittenRun.stderr, /released catalog entry changed or removed since base/);
  // A base without the last entry makes it a new release that must carry its own changelog text.
  await writeFile(file, JSON.stringify(JSON.parse(original).slice(0, -1), null, 2) + '\n');
  git('commit', '-qam', 'fewer');
  const fewer = git('rev-parse', 'HEAD').stdout.trim();
  await writeFile(file, original);
  const fresh = run(fewer);
  assert.equal(fresh.status, 0, fresh.stderr);
  assert.match(fresh.stdout, /1 new release/);
});
