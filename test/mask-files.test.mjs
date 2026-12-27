// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskFiles, masksItsFiles } from '../dist/executors/load/mask-files.js';
import { redactValues } from '../dist/result-profile.js';
import { emitFailedExchange } from '../dist/executors/load/failed-exchange.js';

const folder = async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mask-files-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
};

test('a secret is hidden at every position of a piece, and a longer one wins over its own start', async t => {
  const dir = await folder(t);
  const values = ['abc-longer-é', 'abc'];
  for (let offset = 0; offset < 24; offset++) {
    const path = join(dir, 'log-' + offset), before = Buffer.concat([Buffer.alloc(offset, 120), Buffer.from([0, 255, 200])]);
    await writeFile(path, Buffer.concat([before, Buffer.from('abc-longer-é|abc|ab')]));
    await maskFiles(dir, values, 8);
    assert.deepEqual(await readFile(path), Buffer.concat([before, Buffer.from('********|********|ab')]), 'offset ' + offset);
  }
});

test('nested files are masked in place, others stay untouched, and nothing temporary is left', async t => {
  const dir = await folder(t);
  await mkdir(join(dir, 'a/b'), { recursive: true });
  await writeFile(join(dir, 'a/b/urls.txt'), 'http://x/p%40ss%2Fword', { mode: 0o640 });
  await writeFile(join(dir, 'other.txt'), 'plain');
  const { mtimeMs } = await stat(join(dir, 'other.txt'));
  await maskFiles(dir, redactValues({ MINIPERF_REDACT_ENV: 'T', T: 'p@ss/word' }));
  assert.equal(await readFile(join(dir, 'a/b/urls.txt'), 'utf8'), 'http://x/********');
  assert.equal((await stat(join(dir, 'a/b/urls.txt'))).mode & 0o777, 0o640);
  assert.equal((await stat(join(dir, 'other.txt'))).mtimeMs, mtimeMs);
  assert.deepEqual((await readdir(dir, { recursive: true })).sort(), ['a', 'a/b', 'a/b/urls.txt', 'other.txt']);
});

test('an engine reads its results first, and its files are masked even when that fails', async t => {
  const dir = await folder(t), path = join(dir, 'raw.log');
  await writeFile(path, 'token s3cr3t-value');
  process.env.MINIPERF_REDACT_ENV = 'MASK_FILES_TOKEN'; process.env.MASK_FILES_TOKEN = 's3cr3t-value';
  t.after(() => { delete process.env.MINIPERF_REDACT_ENV; delete process.env.MASK_FILES_TOKEN; });
  let read;
  const engine = masksItsFiles({ async postProcess() { read = await readFile(path, 'utf8'); throw new Error('bad results'); } }, () => dir);
  await assert.rejects(engine.postProcess({}), /bad results/);
  assert.equal(read, 'token s3cr3t-value');
  assert.equal(await readFile(path, 'utf8'), 'token ********');

  const events = [];
  await emitFailedExchange({ emit: async event => { events.push(event); } }, { scenarioId: 's', executor: 'k6' }, {
    timestamp: 1, duration: 1, label: 'open s3cr3t-value', code: '404', message: 'no s3cr3t-value', method: 'GET', url: 'http://x/s3cr3t-value',
    requestHeaders: { Authorization: 'Bearer s3cr3t-value' }, responseHeaders: { 'set-cookie': 's3cr3t-value' },
    requestBody: Buffer.from('a s3cr3t-value'), responseBody: 'b s3cr3t-value', source: 'test', status: 404 });
  assert.equal(JSON.stringify(events).includes('s3cr3t-value'), false);
  assert.equal(events[0].evidence.request.body.toString(), 'a ********');
  assert.equal(events[0].evidence.request.original_bytes, 14);
  assert.equal(events[0].evidence.response.original_bytes, 14);
});
