// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { maskFiles, masksItsFiles } from '../dist/executors/load/mask-files.js';
import { createEvidenceStore } from '../dist/evidence.js';
import { stableLabelCatalogId } from '../dist/error-identity.js';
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

  const store = createEvidenceStore({ path: join(dir, 'evidence.json'), runnerId: 'r', enabled: true });
  await emitFailedExchange({ emit: async event => { store.record(event.evidence); } }, { scenarioId: 's', executor: 'k6' }, {
    timestamp: 1, duration: 1, label: 'open s3cr3t-value', code: '404', message: 'no s3cr3t-value', method: 'GET', url: 'http://x/s3cr3t-value',
    requestHeaders: { Authorization: 'Bearer s3cr3t-value' }, responseHeaders: { 'set-cookie': 's3cr3t-value' },
    requestBody: Buffer.from('a s3cr3t-value'), responseBody: 'b s3cr3t-value', source: 'test', status: 404 });
  const [saved] = store.items();
  assert.equal(JSON.stringify(store.items()).includes('s3cr3t-value'), false);
  assert.equal(saved.request.body_text, 'a ********');
  assert.equal(saved.request.body_bytes, 14);
  assert.equal(saved.response.body_bytes, 14);
  assert.equal(saved.label_id, stableLabelCatalogId('open ********'));
});

test('a file or folder that cannot be masked does not keep the others from being masked', async t => {
  if (process.getuid?.() === 0) return t.skip('root can read every file');
  const dir = await folder(t);
  for (const name of ['a', 'b', 'c']) await writeFile(join(dir, name), 'x secret-1');
  await writeFile(join(dir, 'a.masking'), 'left by a stopped run');
  await chmod(join(dir, 'b'), 0);
  await mkdir(join(dir, 'closed'), { mode: 0 });
  await assert.rejects(maskFiles(dir, ['secret-1']), { code: 'EACCES' });
  assert.equal(await readFile(join(dir, 'a'), 'utf8'), 'x ********');
  assert.equal(await readFile(join(dir, 'c'), 'utf8'), 'x ********');
});
