// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const cli = resolve('dist/cli.js');
const bundle = process.env.MINIPERF_GATLING_PROJECT;
const binaries = {
  jmeter: process.env.MINIPERF_JMETER_PATH,
  gatling: bundle && join(bundle, 'mvnw'),
  locust: process.env.MINIPERF_LOCUST_PATH,
};

function checkout(origin) {
  return {
    'data-sources': ['items.csv'],
    requests: [
      { label: 'Create item', method: 'POST', url: origin + '/orders',
        body: 'sku=${sku}', 'extract-regexp': { receipt: 'id=(order-[0-9]+)' } },
      { label: 'Fetch item', method: 'GET', url: origin + '/orders/${receipt}',
        assert: [{ subject: 'body', regexp: false, contains: ['accepted'] }] },
    ],
  };
}

// A different ID and verdict per iteration catch both stale captures and ignored checks.
async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'compat-correlated-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'items.csv'), 'sku,quantity\natlas,1\nnovel,2\n');
  const hits = [];
  let serial = 0;
  let simulation;
  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    hits.push([req.method, req.url, Buffer.concat(chunks).toString()]);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST') {
      // The staged Java source is removed on exit. Read it while the first POST is in flight.
      if (serial === 0) {
        const stage = (await readdir(cwd)).find(name => name.startsWith('miniperf-gatling-'));
        if (stage) simulation = await readFile(join(cwd, stage, 'src/test/java/MiniperfSimulation.java'), 'utf8');
      }
      res.writeHead(201).end('id=order-' + ++serial);
    } else res.end(req.url === '/orders/order-1' ? 'accepted' : 'pending');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function run(executor, scenario = checkout(origin), options = {}) {
    const artifacts = await mkdtemp(join(cwd, 'out-'));
    const config = {
      settings: { 'artifacts-dir': artifacts },
      modules: { [executor]: { path: binaries[executor] ?? join(cwd, 'missing-' + executor) } },
      execution: [{ executor, scenario: 'checkout', concurrency: 1, iterations: 2, ...options }],
      scenarios: { checkout: scenario },
      reporting: [{ module: 'passfail', criteria: ['fail>0%, continue as failed'] }],
    };
    await writeFile(join(cwd, 'scenario.yml'), stringify(config));
    const { code, stdout, stderr } = await promisify(execFile)(process.execPath, [cli, '-n', 'scenario.yml'],
      { cwd, env: { ...process.env, TMPDIR: cwd }, signal: t.signal, timeout: 100_000 })
      .then(result => ({ ...result, code: 0 }), error => error);
    return { code, output: stdout + stderr, artifacts, simulation };
  }
  return { origin, run, hits };
}

function inOrder(source, tokens) {
  let index = 0;
  for (const token of tokens) {
    const next = source.indexOf(token, index);
    assert.ok(next >= 0, 'missing or misplaced generated expression ' + token);
    index = next + token.length;
  }
}

async function rows(artifacts, file) {
  return (await readFile(join(artifacts, file), 'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
}

for (const executor of ['jmeter', 'gatling']) {
  test(executor + ' correlates a CSV POST with its GET and reports one failed body assertion', {
    skip: !binaries[executor], timeout: 120_000,
  }, async t => {
    const { hits, run } = await fixture(t);
    const { code, output, artifacts, simulation } = await run(executor);
    assert.equal(code, 3, output);
    assert.deepEqual(hits, [
      ['POST', '/orders', 'sku=atlas'], ['GET', '/orders/order-1', ''],
      ['POST', '/orders', 'sku=novel'], ['GET', '/orders/order-2', ''],
    ]);
    if (executor === 'jmeter') {
      const dir = (await readdir(artifacts)).find(name => name.startsWith('jmeter-'));
      const jmx = await readFile(join(artifacts, dir, 'generated.jmx'), 'utf8');
      inOrder(jmx, ['<CSVDataSet', 'testname="Create item"', 'sku=${sku}', '<RegexExtractor',
        'name="RegexExtractor.refname">receipt', 'testname="Fetch item"', '/orders/${receipt}',
        '<ResponseAssertion', 'accepted']);
    } else {
      assert.ok(simulation);
      const java = simulation.replace(/text\("([a-zA-Z0-9+/=]*)"\)/g,
        (_, encoded) => JSON.stringify(Buffer.from(encoded, 'base64').toString()));
      inOrder(java, ['feed(separatedValues(', 'http("Create item").httpRequest("POST"', 'sku=#{sku}',
        'regex("id=(order-[0-9]+)").saveAs("receipt")', 'http("Fetch item").httpRequest("GET"',
        '/orders/#{receipt}', 'substring("accepted").exists()']);
    }
    const kpis = await rows(artifacts, 'maxoperf-kpis.ldjson');
    for (const [label, count, failed] of [['Create item', 2, 0], ['Fetch item', 2, 1], ['COMBINED', 4, 1]]) {
      const all = kpis.filter(row => row.sample_kind === 'transaction' && row.label === label && row.outcome === 'all');
      assert.equal(all.reduce((n, row) => n + row.count, 0), count, label);
      assert.equal(all.reduce((n, row) => n + row.fail, 0), failed, label);
    }
    const errors = (await rows(artifacts, 'maxoperf-errors.ldjson')).filter(row => row.label !== 'COMBINED');
    assert.equal(errors.length, 1);
    const [error] = errors;
    assert.equal(error.label, 'Fetch item');
    assert.equal(error.sample_count, 1);
    assert.equal(error.errorType, 'assertion');
    // Gatling's native KO message for a body check doesn't include the HTTP status.
    assert.equal(error.responseCode, executor === 'jmeter' ? '200' : '');
    assert.match(error.responseMessage, executor === 'jmeter' ? /MiniPerf body assertion failed/ : /miniperf authored assertion \d+ \(body\)/);
  });
}

test('unsupported correlated YAML stops before traffic under k6 and Locust', async t => {
  const { run, hits } = await fixture(t);
  // k6 has a generated YAML mode. Without a script, CSV requires opting in explicitly.
  for (const [executor, options, diagnostic] of [
    ['k6', {}, /k6 CSV requires load-source: yaml/],
    ['k6', { 'load-source': 'yaml' }, /Unsupported generated request fields: extract-regexp/],
    ['locust', {}, /Unsupported Locust request fields: extract-regexp/],
  ]) {
    const { code, output } = await run(executor, undefined, options);
    assert.ok(Number.isInteger(code) && code > 0, output);
    assert.match(output, diagnostic);
    assert.deepEqual(hits, []);
  }
});

test('Locust supports CSV query values and body checks on independent POSTs', {
  skip: !binaries.locust, timeout: 120_000,
}, async t => {
  const { run, hits, origin } = await fixture(t);
  const { code, output, artifacts } = await run('locust', {
    'data-sources': ['items.csv'],
    requests: [{ label: 'Create item', method: 'POST', url: origin + '/orders?sku=${csv.sku}',
      body: 'quantity=1', assert: [{ subject: 'body', regexp: false, contains: ['id=order-'] }] }],
  });
  assert.equal(code, 0, output);
  assert.deepEqual(hits, [['POST', '/orders?sku=atlas', 'quantity=1'], ['POST', '/orders?sku=novel', 'quantity=1']]);
  const all = (await rows(artifacts, 'maxoperf-kpis.ldjson'))
    .filter(row => row.sample_kind === 'request' && row.label === 'Create item' && row.outcome === 'all');
  assert.equal(all.reduce((n, row) => n + row.count, 0), 2);
  assert.equal(all.reduce((n, row) => n + row.fail, 0), 0);
});
