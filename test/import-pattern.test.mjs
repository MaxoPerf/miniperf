// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readShards } from '../dist/executors/import-shards.js';

const west = { worker: 'west', pattern: 'nested/part-*.csv', 'offset-ms': -25 };
const east = { worker: 'east', file: 'east.csv' };

async function fixture(t) {
  const project = await mkdtemp(join(await realpath(tmpdir()), 'mp-pattern-'));
  t.after(() => rm(project, { recursive: true, force: true }));
  const dir = join(project, 'reports');
  await mkdir(join(dir, 'nested'), { recursive: true });
  const save = (name, data) => writeFile(join(dir, name), data);
  await save(east.file, 'east');
  async function read(...shards) {
    await save('index.json', JSON.stringify({ version: 1, format: 'jmeter-csv', shards }));
    return readShards(project, 'reports/index.json', t.signal, ['jmeter-csv']);
  }
  return { dir, save, read };
}

test('pattern joins raw segments in ASCII name order under the manifest without adding separators', async t => {
  const { dir, save, read } = await fixture(t);
  await mkdir(join(dir, 'nested/deeper'));
  await save('nested/deeper/part-0.csv', 'ignore nested files');
  await save('nested/part-0Xcsv', 'the period is literal');
  await save('nested/part-0.csv.bak', 'the suffix is anchored');
  await save('nested/not-part-0.csv', 'the prefix is anchored');
  await save('nested/part-z.csv', Buffer.from([0xff]));
  await save('nested/part-2.csv', Buffer.from([0xa9]));
  await save('nested/part-10.csv', Buffer.from([0, 0xc3]));
  await save('nested/part-_x.csv', 'underscore');
  await save('nested/part-Zero.csv', 'upper');
  await save('nested/part-1.csv', 'first');
  const shards = await read(west, east);
  assert.deepEqual(shards, [
    {
      worker: 'west', format: 'jmeter-csv', offsetMs: -25,
      data: Buffer.concat([
        Buffer.from('first'), Buffer.from([0, 0xc3, 0xa9]),
        Buffer.from('upperunderscore'), Buffer.from([0xff]),
      ]),
    },
    { worker: 'east', format: 'jmeter-csv', offsetMs: 0, data: Buffer.from('east') },
  ]);
});

test('multiple wildcards only match the specified basename and require at least one match', async t => {
  const { save, read } = await fixture(t);
  const row = { ...west, pattern: 'nested/part-*-chunk-*.csv' };
  await save('nested/part-01.csv', 'unrelated');
  await assert.rejects(read(east, row));
  await save('nested/part-B-chunk-3.csv', 'second');
  await save('nested/part-A-chunk-2.csv', 'first');
  assert.equal((await read(row))[0].data.toString(), 'firstsecond');
});

test('wildcards cannot reuse a suffix as a prefix, consume dotfiles or require a nonempty gap', async t => {
  const { save, read } = await fixture(t);
  await save('nested/.hidden.csv', 'hidden');
  await assert.rejects(read({ ...west, pattern: 'nested/*.csv' }));
  await assert.rejects(read({ ...west, pattern: 'nested/.*.csv' }));
  await save('nested/a.csv', 'short');
  await save('nested/aa.csv', 'exact');
  const shards = await read({ ...west, pattern: 'nested/a*a.csv' });
  assert.equal(shards[0].data.toString(), 'exact');
});

test('patterns cannot compete with explicit selectors or reuse any segment', async t => {
  const { save, read } = await fixture(t);
  const file = 'nested/part-0.csv';
  await save(file, 'data');
  await assert.rejects(read({ ...west, pattern: '*.json' })); // manifest itself
  for (const extra of [{ file: east.file }, { files: [east.file] }, { file: null }, { files: [] }])
    await assert.rejects(read({ ...west, ...extra }));
  for (const selector of [{ file }, { files: [file] }, { pattern: 'nested/*-0.csv' }]) {
    const other = { worker: 'other', ...selector };
    await assert.rejects(read(west, other));
    await assert.rejects(read(other, west));
  }
});

test('pattern syntax excludes traversal, directory globs and non-star glob operators', async t => {
  const { dir, save, read } = await fixture(t);
  await save('nested/part-1.csv', 'input');
  await save('../part-1.csv', 'outside');
  for (const pattern of [
    null, [], 1, '', 'nested/part-1.csv', '../part-*.csv', 'nested/../nested/part-*.csv',
    join(dir, west.pattern), 'nes*/part-*.csv', '**/part-*.csv', 'nested/part-?*.csv',
    'nested/part-[1]*.csv', 'nested/part-{1,2}*.csv', 'nested\\part-*.csv',
  ]) await assert.rejects(read({ ...west, pattern }), JSON.stringify(pattern));
});

for (const name of ['part-a b.csv', 'part-café.csv', 'part-$.csv']) {
  test('pattern refuses unsafe matching file ' + name, async t => {
    const { save, read } = await fixture(t);
    await save('nested/part-1.csv', 'valid');
    await save('nested/' + name, 'must not silently skip a worker segment');
    await assert.rejects(read(west));
  });
}

test('patterns reject matching directories, empty segments and hard links', async t => {
  const { dir, save, read } = await fixture(t);
  await save('nested/part-1.csv', 'valid');
  const path = join(dir, 'nested/part-2.csv');
  await mkdir(path);
  await assert.rejects(read(west));
  await rm(path, { recursive: true });
  await writeFile(path, '');
  await assert.rejects(read(west));
  await rm(path);
  await link(join(dir, east.file), path);
  await assert.rejects(read(west));
});

test('pattern does not follow a linked directory or matching symlink', { skip: process.platform === 'win32' }, async t => {
  const { dir, save, read } = await fixture(t);
  await save('nested/part-1.csv', 'valid');
  await symlink(join(dir, 'nested'), join(dir, 'alias'));
  await assert.rejects(read({ ...west, pattern: 'alias/part-*.csv' }));
  await symlink(join(dir, east.file), join(dir, 'nested/part-2.csv'));
  await assert.rejects(read(west));
});

test('256 segments is a manifest-wide limit including explicit files and pattern matches', async t => {
  const { save, read } = await fixture(t);
  for (let i = 0; i < 255; i++) await save('nested/part-' + i + '.csv', 'x');
  assert.equal((await read(east, west))[1].data.length, 255);
  await save('nested/part-255.csv', 'x');
  assert.equal((await read(west))[0].data.length, 256);
  for (const selector of [{ file: east.file }, { files: [east.file] }, { pattern: 'east*.csv' }]) {
    const other = { worker: 'east', ...selector };
    await assert.rejects(read(west, other));
    await assert.rejects(read(other, west));
  }
  await save('nested/part-256.csv', 'x');
  await assert.rejects(read(west));
});

test('list known parts to require completeness even when a pattern would skip a gap', async t => {
  const { save, read } = await fixture(t);
  const files = ['nested/part-01.csv', 'nested/part-02.csv', 'nested/part-03.csv'];
  await save(files[0], 'one');
  await save(files[2], 'three');
  assert.equal((await read(west))[0].data.toString(), 'onethree');
  await assert.rejects(read({ worker:'west', files }), /Cannot read input/);
});
