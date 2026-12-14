import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createProxyRecorder } from '../dist/services/proxy-recorder.js';

const simple = '<jmeterTestPlan><hashTree><HTTPSamplerProxy/></hashTree></jmeterTestPlan>';
const smart = '<jmeterTestPlan><hashTree/></jmeterTestPlan>';
const supported = { skip: !['linux', 'win32'].includes(process.platform) };

async function fixture(t, { reason = { exitCode: 0 }, keyboard = false, rejectStart = false } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'proxy-parity-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const calls = [], output = [], scope = { label: 'shop' };
  const server = createServer((req, res) => {
    const path = req.url.replace(/^\/api\/latest\/proxy/, '');
    calls.push(req.method + ' ' + path);
    if (path === '/simple') return res.end(simple);
    if (path === '/smart') return res.end(smart);
    const reply = result => res.end(JSON.stringify({ result }));
    if (!path) return reply({ host: '127.0.0.1', port: server.address().port, status: 'stopped' });
    if (path === '/recording/start' && rejectStart) return res.writeHead(400).end();
    if (path.startsWith('/recording/')) return reply(true);
    if (path === '/download?format=jmx&smart=false') return reply(address + '/simple');
    if (path === '/download?format=jmx&smart=true') return reply(address + '/smart');
    res.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const address = 'http://127.0.0.1:' + server.address().port;
  const service = (spec = {}) => createProxyRecorder(spec, {
    moduleSettings: { address, token: 'fixture-key' }, projectDir: dir, artifactsDir: dir, recorder: scope,
    output: line => output.push(line), stopReason: () => reason, keyboardInterrupt: () => keyboard,
  });
  const ctx = { signal: t.signal };
  async function record(spec) {
    const recorder = service(spec);
    try {
      await recorder.prepare(ctx);
      await recorder.startup(ctx);
      assert.equal(scope.address, address);
    } finally {
      await recorder.shutdown(ctx);
      await recorder.postProcess(ctx);
    }
    assert.equal(scope.address, undefined);
  }
  return { calls, output, dir, record, service, ctx };
}

const lifecycle = ['GET ', 'POST /recording/clear', 'POST /recording/start', 'POST /recording/stop'];
const retrieved = [...lifecycle, 'GET /download?format=jmx&smart=false', 'GET /simple',
  'GET /download?format=jmx&smart=true', 'GET /smart'];

test('the Smart JMX override cannot overwrite the automatically allocated simple plan', supported, async t => {
  const { dir, calls, output, record } = await fixture(t);
  await writeFile(join(dir, 'generated_shop.simple.jmx'), 'existing');
  await record({ 'smart-output': 'generated_shop-1.simple.jmx' });
  assert.deepEqual(calls, retrieved);
  assert.equal(await readFile(join(dir, 'generated_shop.simple.jmx'), 'utf8'), 'existing');
  assert.equal(await readFile(join(dir, 'generated_shop-1.simple.jmx'), 'utf8'), smart);
  assert.equal(await readFile(join(dir, 'generated_shop-2.simple.jmx'), 'utf8'), simple);
  assert.equal(output.filter(line => line.includes('no HTTP samplers')).length, 1);
});

test('both explicit JMX destinations must be different through directory aliases', supported, async t => {
  const { dir, calls, record } = await fixture(t);
  await symlink(dir, join(dir, 'alias'), process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(record({ 'simple-output': 'plan.jmx', 'smart-output': 'alias/plan.jmx' }), /paths must differ/);
  assert.deepEqual(calls, []);
});

test('a non-keyboard stopping reason skips JMX even with a zero exit code', supported, async t => {
  const { dir, calls, record } = await fixture(t, { reason: { exitCode: 0, message: 'Stopped by criterion' } });
  await record();
  assert.deepEqual(calls, lifecycle);
  assert.deepEqual(await readdir(dir), []);
});

test('Ctrl-C still retrieves both plans after a confirmed start', supported, async t => {
  const { dir, calls, record } = await fixture(t, { reason: { exitCode: 1, message: 'Interrupted' }, keyboard: true });
  await record({ 'simple-output': 'plain.jmx', 'smart-output': 'optimized.jmx' });
  assert.deepEqual(calls, retrieved);
  assert.equal(await readFile(join(dir, 'plain.jmx'), 'utf8'), simple);
  assert.equal(await readFile(join(dir, 'optimized.jmx'), 'utf8'), smart);
});

test('interruption during a rejected start stops the recorder but cannot collect a previous recording', supported, async t => {
  const { dir, calls, record } = await fixture(t, { reason: { exitCode: 1 }, keyboard: true, rejectStart: true });
  await assert.rejects(record(), /HTTP 400/);
  assert.deepEqual(calls, lifecycle);
  assert.deepEqual(await readdir(dir), []);
});

test('repeated cleanup cannot stop another run or release its recorder lease', supported, async t => {
  const { calls, service, ctx } = await fixture(t);
  const old = service(), next = service();
  await old.prepare(ctx);
  await old.startup(ctx);
  await old.shutdown(ctx);
  await old.postProcess(ctx);
  await next.prepare(ctx);
  await next.startup(ctx);
  try {
    await old.shutdown(ctx);
    await old.postProcess(ctx);
    assert.deepEqual(calls, [...retrieved, ...lifecycle.slice(0, 3)]);
    await assert.rejects(service().prepare(ctx), /already in use/);
  } finally {
    await next.shutdown(ctx);
    await next.postProcess(ctx);
  }
});
