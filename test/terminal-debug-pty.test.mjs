// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const driver = fileURLToPath(new URL('./fixtures/terminal-hold-pty.py', import.meta.url));
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const skip = process.platform === 'win32';

async function drive(t, args, spec, env = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'mini-dash-'));
  t.after(() => rm(cwd, {recursive:true, force:true}));
  const clean = {...process.env, TERM:'xterm-256color', LANG:'C.UTF-8', HOME:cwd};
  for (const name of ['CI', 'NO_COLOR', 'LC_ALL', 'LC_CTYPE', 'MAXOPERF_API_KEY', 'MAXOPERF_API_URL']) delete clean[name];
  const run = spawnSync('python3', [driver, process.execPath, cli, ...args],
    {cwd, input:JSON.stringify(spec), encoding:'utf8', timeout:60000, env:{...clean, ...env}});
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

const plain = frame => frame.replace(/\x1b\[[0-9;]*m/g, '');
const fits = (frame, columns, rows) => {
  const lines = plain(frame).split('\n');
  assert.ok(lines.length <= rows, frame);
  for (const line of lines) assert.ok([...line].length <= columns, line);
};

for (const columns of [80, 120]) test(`a breakpoint shows steps, variable names and a prompt at ${columns} columns`, {skip, timeout:70000}, async t => {
  const result = await drive(t, ['run', 'shop.yaml', '--break', 'pay'], {columns, rows:40, files:{'shop.yaml':JSON.stringify({
    execution:[{scenario:'checkout', iterations:1}], scenarios:{checkout:{variables:{cartId:'private-value'}, steps:[
      {label:'Add to cart', request:{url:'TARGET/cart?key=private-query'}}, {id:'pay', label:'Pay', request:{url:'TARGET/pay', method:'POST'}}]}}})},
    steps:[{expect:['PAUSED', 'break >'], key:'v\r'}, {expect:['cartId: string', 'break >'], key:'c\r'}]}, {NO_COLOR:'1'});
  assert.equal(result.status, 0, result.after);
  const screen = result.frames[0];
  fits(screen, columns, 40);
  assert.match(screen, /before step 2 · request/);
  assert.match(screen, /✓ 1 .*Add to cart .*GET \/cart .*\d+ ms/);
  assert.match(screen, /▶ 2 .*Pay .*POST \/pay .*next/);
  assert.match(screen, /cartId .*string/);
  assert.doesNotMatch(result.after, /private-value|private-query|\bshared: object/);
});
