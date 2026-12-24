// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { XMLParser } from 'fast-xml-parser';
import { stringify } from 'yaml';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const orders = { path: 'queue.yaml', as: 'orders', with: { queue: 'orders' } };
const returns = { path: 'queue.yaml', as: 'returns', with: { queue: { env: 'QUEUE' }, limit: '500ms' } };

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'monitor-instances-'));
  t.after(() => rm(cwd, { force: true, recursive: true }));
  const queries = [];
  const server = createServer((req, res) => {
    const query = new URL(req.url, 'http://fixture').searchParams.get('query');
    queries.push(query);
    const lag = query === 'lag_ms{queue="orders"}' ? '1000' : '501';
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ status: 'success', data: { resultType: 'scalar', result: [Date.now() / 1000, lag] } }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve) => server.close(resolve)));

  await writeFile(
    join(cwd, 'queue.yaml'),
    `monitorVersion: 1
parameters:
  queue: {type: identifier}
  limit: {type: duration, default: 1s}
services:
  - module: monitoring
    prometheus:
      - endpoint: http://127.0.0.1:${server.address().port}
        query: 'lag_ms{queue="{{queue}}"}'
        label: queue
        metric: lag
        unit: milliseconds
        logging: true
    criteria:
      - source: queue
        metric: lag
        above: '{{limit}}'
`,
  );
  await writeFile(join(cwd, 'input.jtl'), 'timeStamp,elapsed,label,responseCode,success\n1000,25,checkout,200,true\n');
  return async (second, env, code) => {
    const workload = {
      includedConfigs: [orders, second],
      settings: { artifactsDir: 'out' },
      execution: [{ executor: 'external-results-loader', dataFile: 'input.jtl' }],
      reporting: [{ module: 'junit-xml', 'data-source': 'pass-fail', filename: 'out/checks.xml' }],
    };
    await writeFile(join(cwd, 'run.yaml'), stringify(workload));
    const result = await promisify(execFile)(process.execPath, [cli, '-n', 'run.yaml'], {
      cwd,
      env: { HOME: cwd, USERPROFILE: cwd, TMPDIR: cwd, TEMP: cwd, TMP: cwd, ...env },
      timeout: 15000,
      signal: t.signal,
    }).catch((error) => error);
    const output = result.stdout + result.stderr;
    assert.equal(result.code ?? 0, code, output);
    const directory = join(cwd, 'out');
    return { output, queries, directory, read: (file) => readFile(join(directory, file), 'utf8') };
  };
}

for (const [limit, code] of [
  ['500ms', 3],
  ['501ms', 0],
]) {
  test('two includes isolate the default limit and a returns override of ' + limit, async (t) => {
    const run = await fixture(t);
    const { queries, output, directory, read } = await run(
      { ...returns, with: { ...returns.with, limit } },
      { QUEUE: 'refunds' },
      code,
    );
    assert.deepEqual([...new Set(queries)].sort(), ['lag_ms{queue="orders"}', 'lag_ms{queue="refunds"}']);
    assert.deepEqual(
      (await readdir(directory)).filter((name) => name.startsWith('monitor-') && name.endsWith('.csv')).sort(),
      ['monitor-orders.queue-lag.csv', 'monitor-returns.queue-lag.csv'],
    );
    for (const [name, value] of [
      ['orders', '1000'],
      ['returns', '501'],
    ]) {
      const [header, ...points] = (await read('monitor-' + name + '.queue-lag.csv')).trim().split('\n');
      assert.equal(header, 'ts,value,unit');
      assert.ok(points.length > 0 && points.every((row) => row.endsWith(',' + value + ',milliseconds')));
    }
    const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '' });
    const cases = parser.parse(await read('checks.xml')).testsuites.testsuite.testcase;
    assert.deepEqual(
      cases.map((item) => [item.name, !!item.error]),
      [
        ['Monitor orders.queue.lag > 1s', false],
        ['Monitor returns.queue.lag > ' + limit, code === 3],
      ],
    );
    const { verdict } = JSON.parse(await read('miniperf-verdict.json'));
    assert.equal(verdict.exit_code, code);
    if (code === 3) {
      assert.equal(verdict.reason, 'criterion_failed');
      assert.match(output, /returns\.queue\.lag > 500ms.*501 milliseconds/);
    }
    const rows = (await read('maxoperf-kpis.ldjson')).trim().split('\n').map(JSON.parse);
    const checkout = rows.filter((row) => row.label === 'checkout' && row.outcome === 'all');
    assert.deepEqual(
      checkout.map((row) => [row.count, row.fail]),
      [[1, 0]],
    );
  });
}

for (const [fault, second, env, diagnostic] of [
  ['missing environment binding', returns, {}, /missing environment binding/i],
  ['invalid queue identifier', returns, { QUEUE: 'bad"queue' }, /identifier/i],
  ['duplicate namespace', { ...returns, as: 'orders' }, { QUEUE: 'refunds' }, /namespace/i],
  ['invalid duration', { ...returns, with: { queue: 'refunds', limit: '1kg' } }, {}, /duration/i],
  ['unknown parameter', { ...returns, with: { queue: 'refunds', typo: '1s' } }, {}, /unknown parameter/i],
]) {
  test('a second instance with ' + fault + ' blocks both monitors before polling', async (t) => {
    const run = await fixture(t);
    const { queries, output, read } = await run(second, env, 1);
    assert.deepEqual(queries, []);
    assert.match(output, diagnostic);
    await assert.rejects(read('maxoperf-kpis.ldjson'), { code: 'ENOENT' });
  });
}
