// tier: e2e
import {loadInspection} from '../dist/inspect.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { once } from 'node:events';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const bin = resolve('dist/cli.js');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function waitForFile(path, exited, timeout = 10000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    try { return await readFile(path, 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (exited()) throw new Error(`CLI exited before handshake: ${path}`);
    await pause(25);
  }
  throw new Error(`Handshake timed out: ${path}`);
}
async function fixture(t, mode) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-signal-'));
  t.after(async () => {
    try { const child = JSON.parse(await readFile(join(dir, 'artifacts', 'child-ready'), 'utf8')); process.kill(child.pid, 'SIGKILL'); } catch (error) { if (error.code !== 'ENOENT' && error.code !== 'ESRCH') throw error; }
    await rm(dir, {recursive:true, force:true});
  });
  const plugin = join(dir, 'node_modules', 'signal-fixture');
  await mkdir(plugin, {recursive:true});
  await writeFile(join(plugin, 'package.json'), JSON.stringify({name:'signal-fixture', version:'1.0.0', type:'module', exports:'./index.js'}));
  await writeFile(join(plugin, 'index.js'), `
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const marker = name => appendFileSync(join(process.env.MINIPERF_ARTIFACTS_DIR, 'events'), name + '\\n');
export default {
 manifest: {id:'signal-fixture', packageVersion:'1.0.0', sdkVersion:'^0.1.0', configSchema:{type:'object'}, hooks:[], sampleKinds:[], controls:[], capabilities:[]},
 contributions: {executors: {worker: {create() {
  let child, exited;
  return {
   async startup() {
    child = spawn(process.execPath, ['-e', 'process.stdout.write(JSON.stringify({pid:process.pid,artifact:process.env.MINIPERF_ARTIFACTS_DIR})+"\\\\n");setInterval(()=>{},1000)'], {stdio:['ignore','pipe','inherit']});
    exited = once(child, 'exit');
    const [data] = await once(child.stdout, 'data');
    writeFileSync(join(process.env.MINIPERF_ARTIFACTS_DIR, 'child-ready'), data);
   },
   async check() {
    writeFileSync(join(process.env.MINIPERF_ARTIFACTS_DIR, 'active'), String(process.pid));
    ${mode === 'first-error' ? "throw new Error('first check failure');" : "await exited; return true;"}
   },
   async shutdown() { marker('shutdown'); child.kill('SIGTERM'); await exited; marker('child-exited'); ${mode === 'cleanup-error' || mode === 'first-error' ? "throw new Error('cleanup failure');" : ''} },
   async postProcess() { marker('postprocess'); }
  };
 }}}, reporters:{output:{async flush() { marker('flush'); }}} }
};`);
  const artifacts = join(dir, 'artifacts');
  const config = {settings:{plugins:['signal-fixture'], 'artifacts-dir':artifacts}, execution:[{executor:'signal-fixture:worker', scenario:{requests:[]}}], reporting:['signal-fixture:output']};
  const configPath = join(dir, 'config.json');
  await writeFile(configPath, JSON.stringify(config));
  return {dir, artifacts, configPath};
}
async function launch(t, fixture, pty = false) {
  const args = ['-n', fixture.configPath];
  // `script` supplies a real PTY; its shell execs the CLI so the ready PID receives the signal.
  const proc = pty ? spawn('script', ['-q', '-e', '-c', `exec "${process.execPath}" "${bin}" -n "${fixture.configPath}"`, '/dev/null'], {cwd:fixture.dir}) : spawn(process.execPath, [bin, ...args], {cwd:fixture.dir});
  let output = '', finished = false;
  proc.stdout.on('data', data => output += data); proc.stderr.on('data', data => output += data);
  const done = once(proc, 'close').then(([code, signal]) => { finished = true; return {code, signal, output}; });
  t.after(() => { if (!finished) proc.kill('SIGKILL'); });
  return {proc, done, isDone:() => finished};
}
async function verifyMarkers(artifacts) {
  const markers = (await readFile(join(artifacts, 'events'), 'utf8')).trim().split('\n');
  for (const name of ['shutdown', 'child-exited', 'postprocess', 'flush']) assert.equal(markers.filter(x => x === name).length, 1, `${name}: ${markers}`);
  assert.ok(markers.indexOf('shutdown') < markers.indexOf('child-exited'));
  assert.ok(markers.indexOf('child-exited') < markers.indexOf('postprocess'));
  assert.ok(markers.indexOf('postprocess') < markers.indexOf('flush'));
}
for (const [signal, pty] of [['SIGINT', false], ['SIGTERM', true]]) {
  test(`${signal} reaches active bin, terminates child and flushes once${pty ? ' under a PTY' : ''}`, {timeout:15000}, async t => {
    const f = await fixture(t, 'cleanup-error');
    const run = await launch(t, f, pty);
    const pid = Number(await waitForFile(join(f.artifacts, 'active'), run.isDone));
    const child = JSON.parse(await readFile(join(f.artifacts, 'child-ready'), 'utf8'));
    assert.equal(child.artifact, f.artifacts);
    process.kill(pid, signal);
    const result = await run.done;
    await verifyMarkers(f.artifacts);
    assert.deepEqual((await loadInspection(f.artifacts)).runVerdict,signal === 'SIGTERM'
      ? {status:'interrupted',exit_code:null,reason:'termination',signal} : {status:'interrupted',exit_code:1,reason:'interrupt'});
    assert.throws(() => process.kill(child.pid, 0), {code:'ESRCH'});
    assert.equal(result.code, signal === 'SIGTERM' ? 143 : 1, result.output);
    if (signal === 'SIGTERM') assert.doesNotMatch(result.output,/Interrupted|Done performing with code:/);
    else assert.match(result.output, /Interrupted/);
    assert.doesNotMatch(result.output, /cleanup failure/);
  });
}
test('first runtime failure wins over cleanup failure and still flushes once', {timeout:15000}, async t => {
  const f = await fixture(t, 'first-error');
  const run = await launch(t, f);
  const result = await run.done;
  assert.equal(result.code, 1, result.output);
  assert.deepEqual((await loadInspection(f.artifacts)).runVerdict,{status:'failed',exit_code:1,reason:'run_error'});
  assert.match(result.output, /first check failure/);
  assert.doesNotMatch(result.output, /cleanup failure/);
  await verifyMarkers(f.artifacts);
  const child = JSON.parse(await readFile(join(f.artifacts, 'child-ready'), 'utf8'));
  assert.equal(child.artifact, f.artifacts);
  assert.throws(() => process.kill(child.pid, 0), {code:'ESRCH'});
});

test('a process killed before finalization leaves the original verdict unavailable', {timeout:15000}, async t => {
  const f = await fixture(t,'clean');
  const run = await launch(t,f);
  const pid = Number(await waitForFile(join(f.artifacts,'active'),run.isDone));
  assert.deepEqual((await loadInspection(f.artifacts)).runVerdict,{status:'unavailable'});
  process.kill(pid,'SIGKILL');
  // The fixture's child owns inherited pipe handles. Release it before waiting for close.
  const child = JSON.parse(await readFile(join(f.artifacts,'child-ready'),'utf8'));
  process.kill(child.pid,'SIGKILL');
  assert.equal((await run.done).signal,'SIGKILL');
  assert.deepEqual((await loadInspection(f.artifacts)).runVerdict,{status:'unavailable'});
});
