// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

const execute = promisify(execFile);
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const native = { skip: !process.env.MINIPERF_JMETER_PATH, timeout: 60000 };

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-conversion-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const received = [];
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    received.push({
      method: req.method,
      url: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (req.url === '/converted') res.setHeader('Set-Cookie', 'visit=1; Path=/');
    res.writeHead(req.url === '/soap/decline' ? 503 : 200).end();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections();
      }),
  );
  const host = '127.0.0.1:' + server.address().port;
  const artifacts = join(dir, 'results');
  await writeFile(
    join(dir, 'report.json'),
    JSON.stringify({
      settings: { 'default-executor': 'jmeter', 'artifacts-dir': artifacts },
      reporting: [{ module: 'passfail', criteria: ['fail>0, continue as failed'] }],
    }),
  );
  const cli = (main, args) =>
    execute(process.execPath, [join(dist, main), ...args], {
      cwd: dir,
      env: { ...process.env, HOME: dir },
    }).catch((error) => {
      error.message += '\n' + error.stdout;
      throw error;
    });
  async function outcomes() {
    const files = await readdir(artifacts);
    const kpis = await readFile(
      join(
        artifacts,
        files.find((name) => name.startsWith('maxoperf-kpis.')),
      ),
      'utf8',
    );
    return summarizeKpiRows(kpis.trim().split('\n').map(JSON.parse)).outcomes;
  }
  return { dir, host, received, cli, outcomes };
}

test('Swagger JSON re-enters JMeter with its path, query and merged headers', native, async (t) => {
  const { dir, host, received, cli, outcomes } = await fixture(t);
  const api = {
    swagger: '2.0',
    info: { title: 'Widget' },
    host,
    schemes: ['http'],
    basePath: '/api',
    securityDefinitions: {
      suite: { type: 'apiKey', in: 'header', name: 'X-Suite' },
      trace: { type: 'apiKey', in: 'header', name: 'X-Trace-Group' },
    },
    security: [{ suite: [], trace: [] }],
    paths: {
      '/items/{id}': {
        get: {
          operationId: 'lookup',
          parameters: [
            { in: 'path', name: 'id', type: 'integer', required: true },
            { in: 'query', name: 'filter', type: 'string', required: true },
            { in: 'header', name: 'x-trace-group', type: 'string', required: true },
          ],
        },
      },
    },
  };
  await writeFile(join(dir, 'swagger.json'), JSON.stringify(api));
  await cli('converters/swagger2yaml.js', [
    'swagger.json',
    '-j',
    '--parameter-interpolation',
    'values',
    '-o',
    'plan.json',
  ]);
  await cli('cli.js', ['-n', 'plan.json', 'report.json', '-o', 'execution.0.iterations=1']);
  assert.equal(received.length, 1);
  assert.equal(received[0].method, 'GET');
  assert.equal(received[0].url, '/api/items/1?filter=some_string');
  assert.equal(received[0].headers['x-suite'], 'TOKEN');
  assert.equal(received[0].headers['x-trace-group'], 'some_string');
  assert.equal(received[0].body, '');
  assert.deepEqual(await outcomes(), { passed: 1, failed_error_code: 0, failed_assertion: 0 });
});

test(
  'SoapUI YAML re-enters JMeter with both empty and nonempty bodies and a failing verdict',
  native,
  async (t) => {
    const { dir, host, received, cli, outcomes } = await fixture(t);
    const project = `<con:soapui-project xmlns:con="http://eviware.com/soapui/config" name="Shop">
    <con:interface name="shop" type="rest"><con:endpoints><con:endpoint>http://${host}</con:endpoint></con:endpoints>
    <con:resource path="/soap/empty"><con:method method="POST"><con:request><con:request/></con:request></con:method></con:resource>
    <con:resource path="/soap/decline"><con:method method="POST"><con:request><con:request><![CDATA[<sku>C-1</sku>]]></con:request></con:request></con:method></con:resource>
    </con:interface></con:soapui-project>`;
    await writeFile(join(dir, 'shop.xml'), project);
    await cli('converters/soapui2yaml.js', ['shop.xml', '-o', 'plan.yml']);
    await assert.rejects(cli('cli.js', ['-n', 'plan.yml', 'report.json']), (error) => {
      assert.equal(error.code, 3, error.stdout + error.stderr);
      return true;
    });
    assert.deepEqual(
      received.map(({ method, url, body }) => ({ method, url, body })),
      [
        { method: 'POST', url: '/soap/empty', body: '' },
        { method: 'POST', url: '/soap/decline', body: '<sku>C-1</sku>' },
      ],
    );
    assert.deepEqual(await outcomes(), { passed: 1, failed_error_code: 1, failed_assertion: 0 });
  },
);

test('each relative URL resolves against its scenario address, including after an absolute request', async (t) => {
  const { loadExecutors } = await import('../dist/executors/load.js');
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-base-address-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const context = {
    signal: new AbortController().signal,
    emit: async () => {},
    reportFailure: () => {},
  };
  const scenario = {
    'default-address': 'http://example.test/api/',
    requests: ['first/page', 'https://other.example.test/other', 'second?page=2'],
  };
  const make = (base) =>
    loadExecutors.k6.create({ scenario: base, scenarioId: 'base', artifactsDir: dir }, context);
  await (await make(scenario)).prepare(context);
  const files = await readdir(dir, { recursive: true });
  const script = await readFile(
    join(
      dir,
      files.find((name) => name.endsWith('generated.js')),
    ),
    'utf8',
  );
  assert.match(script, /http:\/\/example\.test\/api\/first\/page/);
  assert.match(script, /https:\/\/other\.example\.test\/other/);
  assert.match(script, /http:\/\/example\.test\/api\/second\?page=2/);
  await assert.rejects(
    (await make({ ...scenario, 'default-address': 'file:///tmp/' })).prepare(context),
    /default-address/,
  );
});

test('converted JMX runs its original iteration count and request headers', native, async (t) => {
  const { dir, host, received, cli, outcomes } = await fixture(t);
  const source = `<?xml version="1.0"?>
<jmeterTestPlan><hashTree><TestPlan testname="Demo" enabled="true"/><hashTree>
<ThreadGroup testname="visits" enabled="true">
<stringProp name="ThreadGroup.num_threads">1</stringProp>
<stringProp name="ThreadGroup.ramp_time">0</stringProp>
<elementProp name="ThreadGroup.main_controller" elementType="LoopController">
<stringProp name="LoopController.loops">2</stringProp></elementProp></ThreadGroup><hashTree>
<CookieManager enabled="true"/><hashTree/>
<CacheManager enabled="true"/><hashTree/>
<DNSCacheManager enabled="true"/><hashTree/>
<HeaderManager enabled="true"><collectionProp name="HeaderManager.headers">
<elementProp name="" elementType="Header"><stringProp name="Header.name">X-Source</stringProp>
<stringProp name="Header.value">jmx</stringProp></elementProp></collectionProp></HeaderManager><hashTree/>
<HTTPSamplerProxy testname="landing" enabled="true">
<stringProp name="HTTPSampler.protocol">http</stringProp>
<stringProp name="HTTPSampler.domain">127.0.0.1</stringProp>
<stringProp name="HTTPSampler.port">${host.split(':')[1]}</stringProp>
<stringProp name="HTTPSampler.path">/converted</stringProp>
<stringProp name="HTTPSampler.method">GET</stringProp>
</HTTPSamplerProxy><hashTree/></hashTree></hashTree></hashTree></jmeterTestPlan>`;
  await writeFile(join(dir, 'source.jmx'), source);
  await cli('converters/jmx2yaml.js', ['source.jmx', '-q', '-o', 'plan.yml']);
  await cli('cli.js', ['-n', 'plan.yml', 'report.json']);
  assert.deepEqual(
    received.map((r) => r.headers.cookie),
    [undefined, 'visit=1'],
  );
  assert.deepEqual(
    received.map((r) => [r.url, r.headers['x-source']]),
    Array(2).fill(['/converted', 'jmx']),
  );
  assert.deepEqual(await outcomes(), { passed: 2, failed_error_code: 0, failed_assertion: 0 });
});

test('generated JMeter ramps respect finite iterations and include ramp time in scheduled runs', async (t) => {
  const { loadExecutors } = await import('../dist/executors/load.js');
  const dir = await mkdtemp(join(tmpdir(), 'generated-ramp-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const context = {
    signal: new AbortController().signal,
    emit: async () => {},
    reportFailure: () => {},
  };
  async function generate(name, options) {
    const artifactsDir = join(dir, name);
    const task = await loadExecutors.jmeter.create(
      { scenario: { requests: ['http://127.0.0.1/'] }, scenarioId: name, artifactsDir, ...options },
      context,
    );
    await task.prepare(context);
    const files = await readdir(artifactsDir, { recursive: true });
    return readFile(
      join(
        artifactsDir,
        files.find((f) => f.endsWith('generated.jmx')),
      ),
      'utf8',
    );
  }
  const finite = await generate('finite', { 'ramp-up': '2s', iterations: 3 });
  assert.match(finite, /ThreadGroup\.ramp_time">2</);
  assert.match(finite, /LoopController\.loops">3</);
  assert.doesNotMatch(finite, /ThreadGroup\.scheduler">true/);
  const timed = await generate('timed', { 'ramp-up': '2s', 'hold-for': '3s' });
  assert.match(timed, /ThreadGroup\.duration">5</);
  assert.match(timed, /LoopController\.loops">-1</);
  assert.match(await generate('ramp', { 'ramp-up': '2s' }), /ThreadGroup\.duration">2</);
  assert.match(
    await generate('zero', { 'ramp-up': '0s', 'hold-for': '0s' }),
    /LoopController\.loops">1</,
  );
  await assert.rejects(generate('short', { 'ramp-up': '0.5s' }), /whole seconds/);
});
