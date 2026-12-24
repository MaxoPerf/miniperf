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
import { compilePortableJmeter } from '../dist/journey/api-portable-jmeter.js';
import { loadExecutors } from '../dist/executors/load.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

async function workspace(t) {
  const dir = await mkdtemp(join(tmpdir(), 'jmeter-portable-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function scenario(origin) {
  return { steps: [
    { id: 'listOrders', request: { method: 'GET', url: origin + '/orders', status: 200, extract: { item: '$.orders[0].id' } } },
    { id: 'confirm', request: { method: 'GET', url: origin + '/confirm', status: 201, query: { order: '${item}' } } },
  ] };
}

test('portable JMeter requires fixed iterations and rejects mixed execution inputs during prepare', async t => {
  const artifactsDir = await workspace(t);
  const input = scenario('http://127.0.0.1:1');
  const context = { signal: t.signal };
  async function prepare(overrides) {
    const adapter = await loadExecutors.jmeter.create({
      executor: 'jmeter', scenarioName: 'Orders', scenarioId: 'orders', scenario: input,
      artifactsDir, concurrency: 1, iterations: 1, ...overrides,
    }, context);
    await adapter.prepare(context);
  }
  for (const fields of [
    { iterations: undefined }, { concurrency: undefined }, { concurrency: '2' }, { iterations: 1.5 },
    { 'ramp-up': '1s' }, { 'hold-for': '2s' }, { delay: '3s' }, { 'start-at': '12:00' }, { throughput: 50 },
    { 'live-control': {} }, { distributed: ['localhost'] }, { env: { HEAP: 'x' } },
    { moduleSettings: { plugins: ['unknown'] } }, { moduleSettings: { properties: { 'summariser.name': 'x' } } },
  ]) await assert.rejects(prepare(fields), /Portable JMeter/);
  await assert.rejects(prepare({ moduleSettings: { 'protocol-handlers': { rte: 'custom' } } }), /Portable JMeter/);
  await assert.rejects(prepare({ moduleSettings: { cmdline: '-X' } }), /Unsupported jmeter module options/);
  await assert.rejects(prepare({ 'load-source': 'yaml' }), /Unsupported execution options/);
  for (const fields of [
    { script: 'else.jmx' }, { requests: ['/other'] }, { properties: {} }, { timeout: '5s' },
    { steps: [...input.steps, { id: 'unsupported', ai: 'check' }] },
  ]) await assert.rejects(prepare({ scenario: { ...input, ...fields } }));
  await prepare({ moduleSettings: { 'protocol-handlers': { rte: 'rte' } }, scenario: { steps: [{ id: 'simple', request: { method: 'GET', url: 'http://127.0.0.1:1/', status: 200 } }] } });
  const dir = (await readdir(artifactsDir)).find(name => name.startsWith('jmeter-'));
  assert.deepEqual(await readdir(join(artifactsDir, dir)), ['main.jmx']);
});

for (const mode of ['success', 'status', 'extraction-csv', 'extraction-xml', 'extraction-header-csv', 'extraction-header-xml', 'extraction-form-csv', 'extraction-text-xml']) {
  test('portable JMeter CLI retains JTL for ' + mode, {
    skip: !process.env.MINIPERF_JMETER_PATH && 'Requires native JMeter', timeout: 60000,
  }, async t => {
    const cwd = await workspace(t);
    const issued = [], confirmed = [];
    const extraction = mode.startsWith('extraction');
    const capture = mode === 'status' || mode.endsWith('-xml');
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/orders') {
        const id = 'item +&' + issued.length;
        issued.push(id);
        if(mode==='extraction-form-csv')return res.writeHead(404,{'content-type':'application/x-www-form-urlencoded'}).end('id=ok&other=%GG');
        if(mode==='extraction-text-xml')return res.writeHead(404,{'content-type':'text/plain'}).end('id=ok\nID=other');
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
    if (mode.startsWith('extraction-header')) source.steps[0].request.extract.item = { header: 'X-Order-Id' };
    if(mode==='extraction-form-csv')source.steps[0].request.extract.item={form:'id'};
    if(mode==='extraction-text-xml')source.steps[0].request.extract.item={text:'id'};
    const { files } = compilePortableJmeter(JSON.stringify({
      version: 1,
      execution: [{ executor: 'http', scenario: 'Orders', concurrency: 2, iterations: 2 }],
      scenarios: { Orders: source },
    }));
    const settings = { 'artifacts-dir': output, captureErrorBodies: capture };
    await writeFile(join(cwd, 'load.yaml'), files['load.yaml'] +
      '\nsettings: ' + JSON.stringify(settings) + '\nmodules: { jmeter: { downloads-disabled: true } }\n');
    const result = await promisify(execFile)(process.execPath, [cli, '-n', 'load.yaml'], {
      cwd, timeout: 50000, signal: t.signal,
      env: { ...process.env, HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2' },
    }).then(() => ({ code: 0 }), err => ({ code: err.code, log: err.stdout + err.stderr }));
    assert.equal(result.code, mode === 'success' ? 0 : 1, result.log);
    assert.equal(issued.length, 4, result.log);
    assert.deepEqual(confirmed.sort(), extraction ? [] : issued.map(id => ['/confirm', id]).sort());
    const dir = join(output, (await readdir(output)).find(name => name.startsWith('jmeter-')));
    for (const name of ['main.jmx', 'correlation.groovy']) {
      assert.equal((await stat(join(dir, name))).mode & 0o077, 0);
      assert.ok(!(await readdir(cwd)).includes(name));
    }
    const jtl = await readFile(join(dir, 'samples.jtl'), 'utf8');
    const { stdout } = await promisify(execFile)(process.execPath, [cli, 'inspect', output], { cwd });
    const { summary } = JSON.parse(stdout);
    assert.equal(summary.count, extraction ? 4 : 8);
    assert.equal(summary.outcomes.failed_assertion, mode === 'success' ? 0 : 4);
    assert.equal(summary.outcomes.failed_error_code, 0);
    if (capture) {
      assert.equal(jtl.match(/<httpSample /g)?.length, extraction ? 4 : 8);
      assert.equal(jtl.match(/ s="false"/g)?.length, 4);
    } else {
      const rows = jtl.trim().split(/\r?\n/);
      const index = rows.shift().split(',').indexOf('success');
      assert.equal(rows.length, mode === 'success' ? 8 : 4);
      assert.ok(rows.every(row => row.split(',')[index] === String(mode === 'success')));
    }
  });
}

test('JMeter accepts the reference detect-plugins option only when it is off', async t => {
  const artifactsDir = await workspace(t);
  const prepare = async value => {
    const adapter = await loadExecutors.jmeter.create({
      executor: 'jmeter', scenarioName: 'Orders', scenarioId: 'orders', scenario: scenario('http://127.0.0.1:1'),
      artifactsDir, concurrency: 1, iterations: 1, moduleSettings: { 'detect-plugins': value },
    }, { signal: t.signal });
    await adapter.prepare({ signal: t.signal });
  };
  await assert.rejects(prepare(true), /Unsupported jmeter module options: detect-plugins|Portable JMeter/);
  await prepare(false);
});
