// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShards } from '../dist/executors/import-shards.js';

const row = { worker: 'west-1', format: 'gatling-binary', file: 'one.bin' };
const manifest = (shards = [row]) => ({ version: 1, shards });
const bytes = Buffer.from([0, 0xff, 0x80, 42]);

async function fixture(t) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'mp-shards-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = join(root, 'project');
  const dir = join(project, 'reports');
  await mkdir(dir, { recursive: true });
  const file = join(dir, 'manifest.json');
  const save = doc => writeFile(file, typeof doc === 'string' ? doc : JSON.stringify(doc));
  const read = (path = 'reports/manifest.json', signal = new AbortController().signal) =>
    readShards(project, path, signal);
  await save(manifest());
  await writeFile(join(dir, row.file), bytes);
  return { root, project, dir, file, save, read };
}

test('shards resolve relative to their manifest and return independent byte snapshots in manifest order', async t => {
  const { project, dir, save, read } = await fixture(t);
  await writeFile(join(project, row.file), 'wrong base directory');
  await mkdir(join(dir, 'nested'));
  await writeFile(join(dir, 'nested/two.bin'), bytes);
  await writeFile(join(dir, 'three.log'), 'raw');
  await save(manifest([
    { ...row, offsetMs: 86400000 },
    { ...row, worker: 'east', file: 'nested/two.bin', 'offset-ms': -86400000 },
    { worker: 'north', file: 'three.log', format: 'tsung-log' },
  ]));
  const shards = await read();
  await writeFile(join(dir, row.file), 'replaced');
  assert.deepEqual(shards, [
    { worker: 'west-1', format: row.format, data: bytes, offsetMs: 86400000 },
    { worker: 'east', format: row.format, data: bytes, offsetMs: -86400000 },
    { worker: 'north', format: 'tsung-log', data: Buffer.from('raw'), offsetMs: 0 },
  ]);
  shards[0].data.fill(0);
  assert.deepEqual(shards[1].data, bytes);
});

test('rejects malformed or ambiguous manifests, unsafe workers and invalid offsets', async t => {
  const { save, read } = await fixture(t);
  const source = JSON.stringify(manifest());
  for (const doc of [
    '', source.slice(0, -1), null, [], {}, manifest([]), manifest(null),
    { ...manifest(), version: 2 }, { ...manifest(), extra: true },
    source.replace('"version":1', '"version":0,"version":1'),
    source.replace('"worker"', '"w\\u006frker":"other","worker"'),
    manifest([null]), manifest([{}]),
    ...[
      { extra: 'unexpected' }, { file: 1 }, { file: '' }, { format: 1 }, { format: '' },
      { offsetMs: 0, 'offset-ms': 0 }, { 'offset-ms': 86400001 },
      ...[null, '', 1, 'user name', '../outside', 'x/y', 'x\ny', '__proto__', 'prototype', 'constructor', 'x'.repeat(65)].map(worker => ({ worker })),
      ...[null, false, '1', 1.5, 86400001, -86400001].map(offsetMs => ({ offsetMs })),
    ].map(patch => manifest([{ ...row, ...patch }])),
  ]) {
    await save(doc);
    await assert.rejects(read(), JSON.stringify(doc));
  }
});

test('worker IDs, file paths and underlying file identities must be unique', async t => {
  const { dir, save, read } = await fixture(t);
  await writeFile(join(dir, 'second.bin'), bytes);
  for (const patch of [
    { file: 'second.bin' },
    { worker: 'different' },
    { worker: 'different', file: './one.bin' },
    { worker: 'different', file: 'manifest.json' },
  ]) {
    await save(manifest([row, { ...row, ...patch }]));
    await assert.rejects(read());
  }
  await link(join(dir, row.file), join(dir, 'hardlink.bin'));
  await save(manifest([row, { ...row, worker: 'different', file: 'hardlink.bin' }]));
  await assert.rejects(read());
});

test('neither manifest nor shard may escape its root or designate a directory or empty file', async t => {
  const { root, project, dir, file, save, read } = await fixture(t);
  await writeFile(join(root, 'outside.json'), JSON.stringify(manifest()));
  await writeFile(join(root, row.file), bytes);
  for (const path of ['../outside.json', file, 'reports', 'missing.json']) {
    await assert.rejects(read(path), path);
  }
  await writeFile(join(project, 'outside.bin'), bytes);
  await mkdir(join(dir, 'directory'));
  await writeFile(join(dir, 'empty.bin'), '');
  for (const path of ['../outside.bin', join(dir, row.file), 'directory', 'empty.bin', 'missing.bin']) {
    await save(manifest([{ ...row, file: path }]));
    await assert.rejects(read(), path);
  }
});

test('rejects even in-tree symlinks at the final and intermediate path components', {
  skip: process.platform === 'win32',
}, async t => {
  const { project, dir, file, save, read } = await fixture(t);
  await symlink(file, join(dir, 'alias.json'));
  await symlink(dir, join(project, 'alias'));
  await assert.rejects(read('reports/alias.json'));
  await assert.rejects(read('alias/manifest.json'));
  await symlink(join(dir, row.file), join(dir, 'alias.bin'));
  await symlink(dir, join(dir, 'link'));
  for (const path of ['alias.bin', 'link/one.bin']) {
    await save(manifest([{ ...row, file: path }]));
    await assert.rejects(read(), path);
  }
});

test('a named pipe cannot stall a manifest or shard read', { skip: process.platform === 'win32' }, async t => {
  const { project, dir, save } = await fixture(t);
  const run = promisify(execFile);
  await run('mkfifo', [join(dir, 'pipe')], { timeout: 5000 });
  await save(manifest([{ ...row, file: 'pipe' }]));
  // Isolate a potentially blocking open so a regression cannot strand the test runner.
  const reader = new URL('../dist/executors/import-shards.js', import.meta.url);
  await run(process.execPath, ['--input-type=module', '-e', `
    import assert from 'node:assert/strict';
    import { readShards } from ${JSON.stringify(reader.href)};
    for (const path of ['reports/pipe', 'reports/manifest.json']) {
      await assert.rejects(readShards(process.argv[1], path, new AbortController().signal));
    }
  `, project], { timeout: 5000, killSignal: 'SIGKILL' });
});

test('accepts 64 separate shards and rejects a 65th even with a distinct worker and file', async t => {
  const { dir, save, read } = await fixture(t);
  const rows = Array.from({ length: 65 }, (_, i) => ({ ...row, worker: 'w' + i, file: i + '.bin' }));
  for (const item of rows) await writeFile(join(dir, item.file), bytes);
  await save(manifest(rows.slice(0, 64)));
  assert.equal((await read()).length, 64);
  await save(manifest(rows));
  await assert.rejects(read());
});

test('enforces the manifest byte limit and a single aggregate shard budget', async t => {
  const { dir, save, read } = await fixture(t);
  const maximum = JSON.stringify(manifest()).padEnd(256 * 1024);
  await save(maximum);
  assert.equal((await read()).length, 1);
  await save(maximum + ' ');
  await assert.rejects(read());

  // Sparse files exercise the aggregate bound without writing large fixtures.
  const second = join(dir, 'two.bin');
  const half = 8 * 1024 * 1024;
  await save(manifest([row, { ...row, worker: 'east', file: 'two.bin' }]));
  await truncate(join(dir, row.file), half);
  await writeFile(second, '');
  await truncate(second, half);
  assert.deepEqual((await read()).map(s => s.data.length), [half, half]);
  await truncate(second, half + 1);
  await assert.rejects(read());
});

test('cancellation stops a valid shard import', async t => {
  const { read } = await fixture(t);
  await assert.rejects(read(undefined, AbortSignal.abort()), { name: 'AbortError' });
});

test('a result directory skips partial copies but never a header-only report as a copy', async t => {
  const { root, project, dir } = await fixture(t);
  const out = join(dir, 'out');
  await mkdir(out);
  const header = 'timeStamp,elapsed,label\n';
  const read = () => readShards(project, 'reports/out', new AbortController().signal, undefined, undefined,
    { directoryFormat: 'jmeter-csv', warning() {} });
  await writeFile(join(out, 'a-empty.jtl'), header);
  await writeFile(join(out, 'b.jtl'), header + '1,2,x\n');
  assert.deepEqual((await read()).map(s => s.worker), ['a-empty.jtl', 'b.jtl']);
  await writeFile(join(out, 'a-empty.jtl'), header + '1,2,x\n');
  await writeFile(join(out, 'b.jtl'), header + '1,2,x\n3,4,y\n');
  assert.deepEqual((await read()).map(s => s.worker), ['b.jtl']);
  assert.ok(root);
});

test('a project reached through a symlinked ancestor still imports', { skip: process.platform === 'win32' }, async t => {
  const { root, project } = await fixture(t);
  await symlink(root, join(await realpath(tmpdir()), `mp-link-${process.pid}`));
  t.after(() => rm(join(tmpdir(), `mp-link-${process.pid}`), { force: true }));
  const via = join(await realpath(tmpdir()), `mp-link-${process.pid}`, 'project');
  const shards = await readShards(via, 'reports/manifest.json', new AbortController().signal);
  assert.equal(shards.length, 1);
  assert.ok(project);
});
