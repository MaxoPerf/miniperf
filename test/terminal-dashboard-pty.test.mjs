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

const project = (url, load) => JSON.stringify({execution:[{scenario:'checkout', ...load}],
  scenarios:{checkout:{steps:[{request:{label:'Open', url:'TARGET/ok'}}, {request:{label:'Pay', url:`TARGET${url}`}}]}}});
const plain = frame => frame.replace(/\x1b\[[0-9;]*m/g, '');
const fits = (frame, columns, rows) => {
  const lines = plain(frame).split('\n');
  assert.ok(lines.length <= rows, frame);
  for (const line of lines) assert.ok([...line].length <= columns, line);
};

for (const [columns, rows] of [[80, 24], [120, 36]]) {
  test(`the finished dashboard stays open with final figures until q at ${columns} columns`, {skip, timeout:70000}, async t => {
    const result = await drive(t, ['run', 'shop.yaml'], {columns, rows, files:{'shop.yaml':project('/ok', {iterations:3, concurrency:2})},
      steps:[{expect:['COMPLETED', 'q', 'exit', 'Scenarios', 'checkout'], settle:1, key:'q'}]});
    assert.equal(result.status, 0, result.after);
    const [frame] = result.frames;
    fits(frame, columns, rows);
    assert.match(plain(frame), /Latency · ms.*p50 \d+/);
    assert.match(plain(frame), /VUs 0\/2/);
    assert.match(frame, /\x1b\[/);
    assert.match(result.after, /Completed 6 iterations\. Results: /);
  });

  test(`NO_COLOR and a plain terminal draw ASCII frames without escapes at ${columns} columns`, {skip, timeout:70000}, async t => {
    const result = await drive(t, ['run', 'shop.yaml'], {columns, rows, files:{'shop.yaml':project('/fail', {iterations:1})},
      steps:[{expect:['FAILED', 'checkout', 'q'], key:'q'}]}, {NO_COLOR:'1', TERM:'dumb'});
    assert.equal(result.status, 1);
    const [frame] = result.frames;
    fits(frame, columns, rows);
    assert.doesNotMatch(frame, /\x1b\[[0-9;]*m/);
    assert.match(frame, /^[\x20-\x7e\n]*$/);
    assert.match(frame, /> checkout/);
    assert.match(frame, /100%/);
  });
}

test('a run stopped by the user shows its figures and leaves a result line', {skip, timeout:70000}, async t => {
  const result = await drive(t, ['run', 'shop.yaml'], {columns:120, rows:36, delay:0.05,
    files:{'shop.yaml':project('/ok', {concurrency:2, 'hold-for':'60s'})}, steps:[
      {expect:['RUNNING', '▶ checkout', 'VUs 2/2'], key:'q'},
      {expect:['Stop the running test?'], key:'y'},
      {expect:['STOPPED', 'exit', 'Scenarios'], settle:1, key:'q'},
    ]});
  assert.equal(result.status, 1);
  assert.match(result.after, /Run stopped before it finished\. Results: /);
  assert.doesNotMatch(result.after, /aborted/);
});

test('virtual users that stop after a failed step are reported while the run goes on', {skip, timeout:70000}, async t => {
  const result = await drive(t, ['run', 'shop.yaml'], {columns:120, rows:36, delay:0.05,
    files:{'shop.yaml':JSON.stringify({execution:[{scenario:'good', concurrency:1, 'hold-for':'60s'}, {scenario:'bad', concurrency:1, 'hold-for':'60s'}],
      scenarios:{good:{steps:[{request:{url:'TARGET/ok'}}]}, bad:{steps:[{request:{url:'TARGET/fail'}}]}}})}, steps:[
      {expect:['RUNNING', 'VUs 1/2', 'stopped after a failed step'], key:'\x03'},
    ]});
  assert.equal(result.status, 1);
  assert.match(result.after, /Run stopped before it finished/);
});

test('CI never waits for a key, so a finished run exits by itself', {skip, timeout:70000}, async t => {
  const result = await drive(t, ['run', 'shop.yaml'], {columns:80, rows:24, files:{'shop.yaml':project('/ok', {iterations:1})}, steps:[]}, {CI:'1'});
  assert.equal(result.status, 0);
  assert.match(result.after, /Completed 1 iteration\. Results: /);
});
