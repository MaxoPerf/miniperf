// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const jmeter = 'vendor.modules.jmeter.JMeterExecutor';
const httpHandler = 'vendor.jmx.http.HTTPProtocolHandler';

async function run(t, { modules = {}, status = 200, executor = 'scalable' }) {
  const dir = await mkdtemp(join(tmpdir(), 'jmeter-alias-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const requests = [];
  const server = createServer((request, response) => {
    requests.push([request.method, request.url]);
    response.writeHead(status).end('loopback');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  await mkdir(join(dir, 'out'));
  const config = {
    settings: { 'artifacts-dir': join(dir, 'out'), captureErrorBodies: false }, modules,
    execution: [{ executor, concurrency: 1, iterations: 1, scenario: 'smoke' }],
    scenarios: { smoke: { requests: [{ method: 'GET', url: 'http://127.0.0.1:' + server.address().port + '/sample' }] } },
    reporting: [{ module: 'passfail', criteria: ['fail>0%'] }],
  };
  await writeFile(join(dir, 'entrypoint.json'), JSON.stringify(config));
  try {
    await exec(process.execPath, [cli, '-n', 'entrypoint.json'], { cwd: dir, timeout: 32000 });
    return { dir, code: 0, requests };
  } catch (error) {
    return { dir, code: error.code, requests, message: error.stdout + error.stderr };
  }
}

test('an unregistered scalable executor fails before any inline request', async t => {
  const result = await run(t, {});
  assert.equal(result.code, 1);
  assert.match(result.message, /No executor registered for "scalable"/);
  assert.deepEqual(result.requests, []);
});

test('pbench is not a built-in executor: it fails before any request', async t => {
  const result = await run(t, { executor: 'pbench' });
  assert.equal(result.code, 1);
  assert.match(result.message, /No executor registered for "pbench"/);
  assert.deepEqual(result.requests, []);
});

for (const handlers of [undefined, { http: 'custom.Handler' }]) {
  test('an inline JMeter class alias rejects ' + (handlers ? 'an unknown handler' : 'a missing HTTP handler'), async t => {
    const result = await run(t, { modules: { scalable: { class: jmeter, 'protocol-handlers': handlers } } });
    assert.equal(result.code, 1);
    assert.match(result.message, /requires protocol-handlers.http/);
    assert.deepEqual(result.requests, []);
  });
}

// feature: workloadKeys/protocol-handlers
for (const status of [200, 503]) {
  test('an explicitly registered JMeter HTTP alias measures ' + status, {
    skip: !process.env.MINIPERF_JMETER_PATH, timeout: 40000,
  }, async t => {
    const modules = { scalable: { class: jmeter, path: process.env.MINIPERF_JMETER_PATH, 'protocol-handlers': { http: httpHandler } } };
    const result = await run(t, { modules, status });
    assert.equal(result.code, status === 200 ? 0 : 3, result.message);
    assert.deepEqual(result.requests, [['GET', '/sample']]);
    const output = join(result.dir, 'out');
    const native = (await readdir(output)).find(name => name.startsWith('jmeter-'));
    assert.ok(native);
    const rows = (await readFile(join(output, native, 'samples.jtl'), 'utf8')).trim().split(/\r?\n/);
    assert.equal(rows.length, 2);
    const fields = Object.fromEntries(rows[0].split(',').map((field, i) => [field, rows[1].split(',')[i]]));
    assert.equal(fields.responseCode, String(status));
    assert.equal(fields.success, String(status === 200));
  });
}
