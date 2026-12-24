// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { remoteExecutors } from '../dist/executors/remote.js';

// A bridge that really runs its commands and the generated wrapper, with a stub native tool.
async function peer(t) {
  const root = await mkdtemp(join(tmpdir(), 'remote-orphan-'));
  const worker = join(root, 'worker'), project = join(root, 'project'), bin = join(root, 'bin');
  for (const path of [worker, project, bin]) await mkdir(path);
  const trace = join(root, 'native.pids');
  await writeFile(join(bin, 'jmeter'), `#!/bin/sh\necho $$ >> '${trace}'\nexec sleep 60\n`, { mode: 0o700 });
  await writeFile(join(project, 'case.jmx'), '<jmeterTestPlan/>');
  const env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const commands = [];
  let launched;
  const server = createServer(async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const send = (value, status = 200) => res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    if (u.pathname === '/info') return send({ os: 'linux', rootPath: worker });
    if (u.pathname === '/upload') {
      const data = await new Request('http://x/upload', { method: 'POST', headers: { 'content-type': req.headers['content-type'] }, body: req, duplex: 'half' }).formData();
      await writeFile(u.searchParams.get('path'), Buffer.from(await data.get('file').arrayBuffer()));
      return send({});
    }
    if (u.pathname === '/file') return send({ chunk: '' });
    const parts = [];
    for await (const part of req) parts.push(part);
    const { command, workingDir } = JSON.parse(Buffer.concat(parts));
    commands.push(command);
    if (command.startsWith('sh ')) {
      launched = { command, workingDir };
      return send({ pid: spawn('sh', ['-c', 'exec ' + command], { cwd: workingDir, env, stdio: 'ignore' }).pid });
    }
    const { stdout } = await promisify(execFile)('sh', ['-c', command], { cwd: workingDir ?? worker }).catch((error) => error);
    send({ output: stdout ?? '' });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const close = () => new Promise((resolve) => { server.closeAllConnections(); server.close(() => resolve()); });
  const pids = async () => (await readFile(trace, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(Number);
  t.after(async () => {
    await close();
    for (const pid of await pids()) try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ }
    await rm(root, { recursive: true, force: true });
  });
  const context = { signal: new AbortController().signal, emit: async () => {}, reportFailure: () => {} };
  const instance = remoteExecutors['remote-jmeter'].create({
    scenario: { script: 'case.jmx' }, scenarioId: 'cart', projectDir: project,
    moduleSettings: { 'bridge-url': `http://127.0.0.1:${server.address().port}`, 'orphan-timeout': '2s' },
  }, context);
  await instance.prepare(context);
  await instance.startup(context);
  while (!(await pids()).length) await sleep(50);
  return { instance, context, worker, commands, close, pids, launched: () => launched, env };
}
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

test('a worker whose controller keeps polling is left running', async (t) => {
  const p = await peer(t);
  for (let i = 0; i < 20; i++) { await p.instance.check(p.context); await sleep(250); }
  const [pid] = await p.pids();
  assert.ok(alive(pid), 'the heartbeat must keep the run alive past the orphan timeout');
  assert.ok(p.commands.some((c) => c.startsWith('touch -c ')));
  await p.instance.shutdown(p.context);
  await p.instance.postProcess(p.context);
  assert.equal(alive(pid), false);
  assert.deepEqual(await readdir(p.worker), []);
});

test('a worker that loses its controller stops the native process and removes its run directory', async (t) => {
  const p = await peer(t);
  const [pid] = await p.pids();
  await p.close(); // partition: no later command can reach the worker
  for (let i = 0; i < 80 && (alive(pid) || (await readdir(p.worker)).length); i++) await sleep(250);
  assert.equal(alive(pid), false, 'orphaned native process survived');
  assert.deepEqual(await readdir(p.worker), []);
});

test('a launch request executed twice starts the native tool once', async (t) => {
  const p = await peer(t);
  const { command, workingDir } = p.launched();
  // The repeat stands in for the first launch: it lives as long as it does and forwards a stop.
  const repeat = spawn('sh', ['-c', 'exec ' + command], { cwd: workingDir, env: p.env, stdio: 'ignore' });
  const ended = once(repeat, 'exit');
  await sleep(500);
  assert.equal(repeat.exitCode, null, 'the repeated launch must not end while the run is active');
  assert.equal((await p.pids()).length, 1);
  const [pid] = await p.pids();
  repeat.kill('SIGTERM');
  await ended;
  assert.equal(alive(pid), false, 'stopping the repeated launch must stop the native process');
  await p.instance.shutdown(p.context);
  await p.instance.postProcess(p.context);
});
