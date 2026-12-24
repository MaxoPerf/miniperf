// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {resolve} from 'node:path';
import {promisify} from 'node:util';

test('the plan reports the selected browser without starting one', async () => {
  const {stdout} = await promisify(execFile)(process.execPath, [resolve('dist/cli.js'), 'plan', resolve('examples/browser/browser-selection/firefox.yaml'), '--json'], {timeout: 60000});
  assert.deepEqual(JSON.parse(stdout).scenarios[0].browsers, ['firefox']);
});
