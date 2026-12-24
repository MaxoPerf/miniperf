// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {resolve} from 'node:path';

test('every command published in the docs matches the CLI help',()=>{
  const run=spawnSync(process.execPath,['scripts/ci/docs-commands.mjs',resolve('dist/cli.js')],{encoding:'utf8',timeout:120000});
  assert.equal(run.status,0,run.stderr);
  assert.match(run.stdout,/published commands match the CLI/);
});
