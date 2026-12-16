import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validate } from '../dist/schemas/index.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('run --json failures, check --json and flow extract --json match their cataloged schemas', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-cli-schema-'));
  t.after(() => rm(dir, {recursive:true, force:true}));
  const run = args => {
    const result = spawnSync(process.execPath, [cli, ...args], {cwd:dir, encoding:'utf8', env:{...process.env, HOME:dir}, timeout:60000});
    return {code:result.status, stderr:result.stderr, value:JSON.parse(result.stdout.trim().split('\n').at(-1))};
  };
  const failed = run(['run', 'missing.yaml', '--json']);
  assert.notEqual(failed.code, 0, failed.stderr);
  assert.deepEqual(validate('run-error', '1.0.0', failed.value), []);

  await writeFile(join(dir, 'miniperf.yaml'), 'scenarios:\n  s:\n    steps:\n      - request:\n          url: http://127.0.0.1:9/login\n      - request:\n          url: http://127.0.0.1:9/cart\n');
  const checked = run(['check', 'miniperf.yaml', '--json']);
  assert.deepEqual(validate('editor-check', '1.0.0', checked.value), [], JSON.stringify(checked.value));
  const extracted = run(['flow', 'extract', 'miniperf.yaml', '--scenario', 's', '--steps', '1-2', '--name', 'open', '--json']);
  assert.equal(extracted.code, 0, extracted.stderr);
  assert.deepEqual(validate('editor-flow-extract', '1.0.0', extracted.value), []);
});
