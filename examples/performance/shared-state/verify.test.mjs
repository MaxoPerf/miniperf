// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';

test('two users hand an order over through shared state and meet at a barrier', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'shared-state-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const {stdout} = await promisify(execFile)(process.execPath, [resolve('dist/cli.js'), 'run', resolve('examples/performance/shared-state/handoff.yaml'), '--frozen', '--json', '--output', join(dir, 'out')], {timeout: 60000});
  const report = JSON.parse(stdout);
  assert.equal(report.completed, 2);
  assert.equal(report.failed, 0);
});
