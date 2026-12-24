// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { emitPortableGatling, portableGatling } from '../dist/executors/classic/gatling-portable.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);
const native = process.env.MINIPERF_GATLING_PROJECT ||
  (process.env.MINIPERF_GATLING_PATH && process.env.MINIPERF_GATLING_MAVEN_REPOSITORY);

test('timed portable Gatling requires explicit requests and an unambiguous bounded schedule', async () => {
  const row = { scenarioId: 'books', concurrency: 2, 'load-source': 'yaml', 'hold-for': '1s' };
  const input = { requests: ['https://books.invalid/'] };
  for (const change of [
    { iterations: 3 }, { 'hold-for': '0s' }, { 'hold-for': '1m' }, { 'hold-for': '864000s', 'ramp-up': '1s' },
    { 'ramp-up': '1.5s' }, { 'load-source': undefined }, { throughput: 10 }, { delay: '1s' },
  ]) await assert.rejects(portableGatling({ ...row, ...change }, input, {}), /Gatling/i);
  await assert.rejects(portableGatling(row, { steps: [] }, {}), /Gatling/i);
  await assert.rejects(portableGatling(row, {
    requests: ['https://books.invalid/?q=${csv.title}'], 'data-sources': ['books.csv'], 'data-offset': 1,
  }, {}), /Gatling/i);
});

test('timed Gatling accepts partial final iterations but still checks labels, groups and failures', async () => {
  const budget = { name: 'catalog', perStep: null, ids: new Set(['read', 'confirm']) };
  const events = [];
  const emit = rows => emitPortableGatling({ emit: event => events.push(event) }, 'id', budget, rows);
  const read = { label: 'read', passed: true, groups: [], timestampMs: 1710000000000, elapsedMs: 5 };
  await emit([read, { ...read, label: 'confirm' }, read]);
  assert.deepEqual(events.map(event => event.label), ['read', 'confirm', 'read']);
  await assert.rejects(emit([{ ...read, label: 'other' }]), /Unexpected/);
  await assert.rejects(emit([{ ...read, groups: ['extra'] }]), /Unexpected/);
  await assert.rejects(emit([{ ...read, passed: false, message: 'private' }]), /failed 1 of 1/);
  assert.equal(events.at(-1).outcome, 'failed_error_code');
  assert.doesNotMatch(JSON.stringify(events), /private/);
});

test('timed Gatling ramps then holds, cycles CSV rows and measures completed requests', {
  timeout: 120000, skip: !native && 'Requires the offline Gatling Maven bundle',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'gatling-timed-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const hits = [];
  const server = createServer((req, res) => {
    hits.push({ url: req.url, at: performance.now() });
    setTimeout(() => res.writeHead(200, { 'Cache-Control': 'max-age=3600' }).end('ok'), 40);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const out = join(cwd, 'out');
  await writeFile(join(cwd, 'books.csv'), 'title\nprivate+atlas\nprivate novel\n');
  await writeFile(join(cwd, 'test.yaml'), stringify({
    settings: { artifactsDir: out },
    execution: [{ executor: 'gatling', scenario: 'catalog', loadSource: 'yaml', concurrency: 1, rampUp: '1s', holdFor: '2s' }],
    scenarios: { catalog: {
      defaultAddress: 'http://127.0.0.1:' + server.address().port,
      dataSources: ['books.csv'], requests: ['/read?q=${csv.title}', '/confirm?q=${csv.title}'],
    } },
  }));
  const { stdout, stderr } = await run(process.execPath, [cli, '-n', 'test.yaml'], {
    cwd, signal: t.signal, timeout: 100000,
  });
  assert.ok(hits.length > 8);
  assert.ok(hits.at(-1).at - hits[0].at > 2100, 'hold must follow the ramp');
  const cycle = ['private%2Batlas', 'private%20novel'].flatMap(q => ['/read?q=' + q, '/confirm?q=' + q]);
  hits.forEach(({ url }, i) => assert.equal(url, cycle[i % cycle.length]));
  const kpis = await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8');
  assert.doesNotMatch(stdout + stderr + kpis, /private|atlas|novel/);
  const rows = kpis.trim().split('\n').map(JSON.parse).filter(row => row.outcome === 'all' && row.label !== 'COMBINED');
  assert.deepEqual(new Set(rows.map(row => row.label)), new Set(['request-1', 'request-2']));
  assert.ok(rows.every(row => row.sample_kind === 'request' && row.fail === 0));
  // The final action must be measured even if it finishes after the deadline.
  const count = rows.reduce((total, row) => total + row.count, 0);
  assert.equal(count, hits.length);
});
