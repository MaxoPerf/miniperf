// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { compilePortableLocust } from '../dist/journey/api-portable-jmeter.js';
import { loadExecutors } from '../dist/executors/load.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'locust-portable-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function scenario(origin) {
  return { steps: [
    { id: 'listOrders', request: { method: 'GET', url: origin + '/orders', status: 200, extract: { item: '$.orders[0].id' } } },
    { id: 'confirm', request: { method: 'GET', url: origin + '/confirm', status: 201, query: { order: '${item}' } } },
  ] };
}

test('portable Locust requires fixed iterations and rejects mixed execution inputs during prepare', async t => {
  const artifactsDir = await workspace(t);
  const input = scenario('http://127.0.0.1:1');
  const context = { signal: t.signal };
  async function prepare(overrides) {
    const adapter = await loadExecutors.locust.create({
      executor: 'locust', scenarioName: 'Orders', scenarioId: 'orders', scenario: input,
      artifactsDir, concurrency: 1, iterations: 1, ...overrides,
    }, context);
    await adapter.prepare(context);
  }
  for (const fields of [
    { iterations: undefined }, { concurrency: undefined }, { concurrency: '2' }, { iterations: 1.5 },
    { 'ramp-up': '1s' }, { 'hold-for': '2s' }, { delay: '3s' }, { 'start-at': '12:00' }, { throughput: 50 },
    { 'live-control': {} }, { master: true }, { workers: 1 }, { env: { HEAP: 'x' } },
  ]) await assert.rejects(prepare(fields), /Portable Locust/);
  await assert.rejects(prepare({ moduleSettings: { cmdline: '-X' } }), /Unsupported locust module options/);
  await assert.rejects(prepare({ 'load-source': 'yaml' }), /Unsupported execution options/);
  for (const fields of [
    { script: 'else.py' }, { requests: ['/other'] }, { properties: {} }, { timeout: '5s' },
    { steps: [...input.steps, { id: 'unsupported', ai: 'check' }] },
  ]) await assert.rejects(prepare({ scenario: { ...input, ...fields } }));
  await prepare({ scenario: { steps: [{ id: 'simple', request: { method: 'GET', url: 'http://127.0.0.1:1/', status: 200 } }] } });
  const dir = (await readdir(artifactsDir)).find(name => name.startsWith('locust-'));
  assert.deepEqual((await readdir(join(artifactsDir, dir))).sort(), ['locustfile.py', 'miniperf_locust.py', 'requests.json']);
});

for (const mode of ['success', 'status', 'extraction']) {
  test('portable Locust CLI measures the per-user schedule for ' + mode, {
    skip: !process.env.MINIPERF_LOCUST_PATH && 'Requires native Locust', timeout: 60000,
  }, async t => {
    const cwd = await workspace(t);
    const issued = [], confirmed = [];
    const iterations = new Map();
    const extraction = mode === 'extraction';
    const capture = mode === 'status';
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/orders') {
        const user = req.headers.cookie ?? 'vu=' + iterations.size;
        res.setHeader('Set-Cookie', user + '; Path=/');
        iterations.set(user, (iterations.get(user) ?? 0) + 1);
        const id = 'item +&' + issued.length;
        issued.push(id);
        return res.writeHead(404).end(JSON.stringify({ orders: extraction ? [] : [{ id }] }));
      }
      const url = new URL(req.url, 'http://localhost');
      confirmed.push([url.pathname, url.searchParams.get('order')]);
      res.writeHead(mode === 'status' ? 200 : 201).end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const output = join(cwd, 'out');
    const source = scenario('http://127.0.0.1:' + server.address().port);
    source.steps[0].request.status = 404;
    const { files } = compilePortableLocust(JSON.stringify({
      version: 1,
      execution: [{ executor: 'http', scenario: 'Orders', concurrency: 2, iterations: 2 }],
      scenarios: { Orders: source },
    }));
    const settings = { 'artifacts-dir': output, captureErrorBodies: capture };
    await writeFile(join(cwd, 'load.yaml'), files['load.yaml'] +
      '\nsettings: ' + JSON.stringify(settings) + '\nmodules: { locust: { downloads-disabled: true } }\n');
    const result = await promisify(execFile)(process.execPath, [cli, '-n', 'load.yaml'], {
      cwd, timeout: 50000, signal: t.signal,
      env: { ...process.env, HOME: cwd, MAXOPERF_RUN_ID: mode === 'status' ? undefined : 'assignment' },
    }).then(() => ({ code: 0 }), err => ({ code: err.code, log: err.stdout + err.stderr }));
    assert.equal(result.code, mode === 'success' ? 0 : 1, result.log);
    assert.equal(issued.length, 4, result.log);
    assert.deepEqual([...iterations.values()], [2, 2]);
    assert.deepEqual(confirmed.sort(), extraction ? [] : issued.map(id => ['/confirm', id]).sort());
    const dir = join(output, (await readdir(output)).find(name => name.startsWith('locust-')));
    for (const name of ['locustfile.py', 'requests.json', 'miniperf_correlation.py', 'miniperf_locust.py']) {
      assert.equal((await stat(join(dir, name))).mode & 0o077, 0);
      assert.ok(!(await readdir(cwd)).includes(name));
    }
    const rows = (await readFile(join(dir, 'samples.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse);
    const requests = rows.filter(row => row.kind === 'request');
    const exchanges = rows.filter(row => row.kind === 'exchange');
    assert.equal(exchanges.length, capture ? 4 : 0);
    for (const exchange of exchanges) {
      assert.equal(new URL(exchange.url).pathname, '/confirm');
      assert.equal(new URL(exchange.url).search, '');
    }
    for (const request of requests) assert.equal(request.code, String(request.status));
    assert.equal(requests.filter(row => row.label === 'listOrders' && row.status === 404).length, 4);
    assert.equal(requests.filter(row => row.label === 'confirm').length, extraction ? 0 : 4);
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'inspect', output, '--tier=request'], { cwd });
    const { summary } = JSON.parse(stdout);
    assert.equal(summary.count, extraction ? 4 : 8);
    assert.equal(summary.outcomes.failed_assertion, mode === 'success' ? 0 : 4);
    assert.equal(summary.outcomes.failed_error_code, 0);
  });
}
