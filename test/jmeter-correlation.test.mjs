import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { promisify } from 'node:util';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';
import { jmeterApiLaunch } from '../dist/executors/load/jmeter-api-launch.js';
import { jmeterCorrelationPlugin } from '../dist/executors/load/jmeter-correlation-plugin.js';
import { compileNativeApi } from '../dist/journey/api-native-export.js';

function plan(base) {
  return JSON.stringify({
    version: 1,
    execution: [{ executor: 'http', scenario: 'Stock', concurrency: 2, iterations: 6 }],
    scenarios: { Stock: { steps: [
      { id: 'getItem', request: {
        url: base + '/new', status: 200, extract: { item: '$.order.id', pair: '$.pair' },
      } },
      { id: 'check', request: {
        url: base + '/check?tag=a%2Fb&type=a%20b', status: 200, query: { target: '${item}', other: '${pair}' },
        extract: { receipt: '$.number' },
      } },
      { id: 'submit', request: {
        method: 'POST', url: base + '/submit', status: 200, query: { number: '${receipt}' },
      } },
    ] } },
  });
}

test('JMeter emits correlation only for plans that need it and rejects unsafe direct input', () => {
  const url = 'https://example.test';
  const step = { id: 'read', method: 'GET', url, status: 200, assertions: [] };
  const emit = steps => jmeterApiExport({ scenario: 'Stock', users: 1, iterations: 1, steps }, 1000);
  assert.deepEqual(Object.keys(emit([step])), ['main.jmx']);
  const { files } = compileNativeApi(plan(url), 'jmeter');
  assert.equal(files['correlation.groovy'], jmeterCorrelationPlugin());
  assert.deepEqual(Object.keys(files).sort(), ['correlation.groovy', 'main.jmx']);
  const producer = { ...step, extract: { item: ['order', 'id'] } };
  const expr = '${__P(injected,1)}';
  for (const extract of [{ [expr]: ['id'] }, { item: [expr] }, { item: [] }, { item: ['password'] }])
    assert.throws(() => emit([{ ...step, extract }]));
  for (const changes of [
    { query: { item: expr } }, { query: { [expr]: 'item' } }, { query: { item: 'unknown' } },
    { url: 'https://other.test', query: { item: 'item' } },
    { url: url + '?Item=a', query: { item: 'item' } },
  ]) assert.throws(() => emit([producer, { ...step, id: 'later', ...changes }]));
});

test('native JMeter rotates encoded per-user values and skips dependents on invalid extraction',
  { skip: !process.env.MINIPERF_JMETER_PATH && 'Requires native JMeter', timeout: 75000 }, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'jmeter-correlation-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const issued = [], checked = [], submitted = [];
  const invalid = [
    '{}', '123', '""', 'null', JSON.stringify('é'.repeat(2049)), '"\\ud800"',
    '"valid","id":"duplicate"', '"private-marker"' + ' '.repeat(32768),
  ];
  let count = 0;
  const server = createServer((req, res) => {
    res.setHeader('content-type', 'application/json');
    if (req.url === '/new') {
      const pair = 'pair-' + ++count;
      if (count > 4) return res.end('{"pair":"' + pair + '","order":{"id":' + invalid[count - 5] + '}}');
      const id = 'private-marker ' + count + '+#%&?=/🦉${__P(injected,1)}';
      issued.push([id, pair]);
      return res.end(JSON.stringify({ pair, order: { id } }));
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/check') {
      checked.push([...url.searchParams]);
      return res.end(JSON.stringify({ number: url.searchParams.get('other') + '/ok' }));
    }
    submitted.push([req.method, url.pathname, ...url.searchParams]);
    res.end('{}');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const { files, summary } = compileNativeApi(plan('http://127.0.0.1:' + server.address().port), 'jmeter');
  for (const [file, text] of Object.entries(files)) await writeFile(join(cwd, file), text);
  const counts = await jmeterApiLaunch({
    cwd, summary, signal: t.signal,
    async run(binary, args, options) {
      assert.equal(options.grant, false);
      const { stdout, stderr } = await promisify(execFile)(binary, args, {
        cwd, timeout: 60000, signal: t.signal,
        env: {
          PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd, JAVA_HOME: process.env.JAVA_HOME,
          HEAP: '-Xms64m -Xmx256m', JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2',
        },
      });
      const log = await readFile(join(cwd, 'jmeter.log'), 'utf8');
      const output = await readFile(join(cwd, 'results.jtl'), 'utf8');
      assert.ok(!(stdout + stderr + log + output).includes('private-marker'));
      assert.doesNotMatch(log, /ERROR/);
      return 0;
    },
  });
  assert.equal(count, 12);
  assert.deepEqual(counts, { requests: 20, failed: 8 });
  assert.deepEqual(checked.sort(), issued.map(([id, pair]) =>
    [['tag', 'a/b'], ['type', 'a b'], ['target', id], ['other', pair]]).sort());
  assert.deepEqual(submitted.sort(), issued.map(([, pair]) =>
    ['POST', '/submit', ['number', pair + '/ok']]).sort());
});
