// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { gatlingExecutor } from '../dist/executors/classic/gatling.js';
import { compilePortableGatling } from '../dist/journey/api-portable-jmeter.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);
const native = process.env.MINIPERF_GATLING_PROJECT ||
  (process.env.MINIPERF_GATLING_PATH && process.env.MINIPERF_GATLING_MAVEN_REPOSITORY);

async function workspace(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'gatling-portable-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  return cwd;
}

function scenario(origin) {
  return { steps: [
    { id: 'listOrders', request: { method: 'GET', url: origin + '/orders', status: 200, extract: { item: '$.orders[0].id' } } },
    { id: 'confirm', request: { method: 'GET', url: origin + '/confirm?fixed=1', status: 201, query: { order: '${item}' } } },
  ] };
}

test('portable Gatling rejects schedule, launcher and script overrides before execution', async t => {
  const artifactsDir = await workspace(t);
  const input = scenario('http://127.0.0.1:1');
  const context = { signal: t.signal };
  async function prepare(overrides) {
    const adapter = await gatlingExecutor.create({
      executor: 'gatling', scenarioId: 'orders', scenarioName: 'Orders', scenario: input,
      artifactsDir, concurrency: 2, iterations: 3, ...overrides,
    }, context);
    try {
      await adapter.prepare(context);
    } finally {
      await adapter.postProcess?.(context);
    }
  }
  for (const fields of [
    { concurrency: undefined }, { iterations: undefined }, { concurrency: '2' }, { iterations: 1.5 },
    { 'ramp-up': '1s' }, { 'hold-for': '10s' }, { delay: '2s' }, { 'start-at': '12:00' },
    { throughput: 1 }, { env: { JAVA_HOME: '.' } }, { moduleSettings: { path: './mvnw' } },
    { moduleSettings: { 'additional-classpath': ['local.jar'] } },
  ]) await assert.rejects(prepare(fields), /Portable Gatling/);
  for (const fields of [
    { script: 'other.java' }, { simulation: 'Other' }, { requests: ['/other'] },
    { steps: [...input.steps, { id: 'unsupported', ai: 'check' }] },
  ]) await assert.rejects(prepare({ scenario: { ...input, ...fields } }));
});

test('portable Gatling points JVM temporary files at its private writable stage', {skip: process.platform === 'win32'}, async t => {
  const cwd = await workspace(t);
  const marker = join(cwd,'jvm-options');
  const wrapper = join(cwd,'mvn');
  await writeFile(wrapper, '#!/bin/sh\nprintf "%s" "$JAVA_TOOL_OPTIONS" > "$TMPDIR/jvm-options"\nexit 1\n', {mode:0o700});
  const {files} = compilePortableGatling(JSON.stringify({
    version: 1, execution: [{executor:'http',scenario:'Orders',concurrency:1,iterations:1}],
    scenarios: {Orders:scenario('http://127.0.0.1:1')},
  }));
  await writeFile(join(cwd, 'load.yaml'), files['load.yaml']);
  await assert.rejects(run(process.execPath,[cli,'-n','load.yaml'],{
    cwd,timeout:30000,env:{...process.env,TMPDIR:cwd,MINIPERF_GATLING_PATH:wrapper,
      MINIPERF_GATLING_MAVEN_REPOSITORY:cwd},
  }));
  const options = await readFile(marker,'utf8');
  assert.ok(options.startsWith('-Djava.io.tmpdir="' + join(cwd,'miniperf-gatling-')));
  assert.ok(options.endsWith('"'));
});

for (const failing of [false, true]) {
  test('portable Gatling CLI counts request labels and per-user iterations ' +
    (failing ? 'across status and extraction failures' : 'on success'), {
    skip: !native && 'Requires the offline Gatling Maven bundle', timeout: 120000,
  }, async t => {
    const cwd = await workspace(t);
    const output = join(cwd, 'out');
    const turns = new Map(), expected = [], confirmed = [];
    const server = createServer((req, res) => {
      const url = new URL(req.url, 'http://localhost');
      const user = req.headers.cookie ?? 'vu=' + turns.size;
      res.setHeader('content-type', 'application/json');
      if (url.pathname === '/orders') {
        const turn = (turns.get(user) ?? 0) + 1;
        turns.set(user, turn);
        res.setHeader('Set-Cookie', user + '; Path=/');
        const id = 'rotated-private-' + user + '-' + turn + ' +/%&extra=x';
        // Never reuse the first iteration's value when a numeric object key
        // appears instead of an array. The third iteration must still run.
        if (failing && turn === 2) return res.end(JSON.stringify({ orders: { 0: { id } } }));
        expected.push([user, '/confirm', [['fixed', '1'], ['order', id]]]);
        return res.end(JSON.stringify({ orders: [{ id }, { id: 'wrong-index' }] }));
      }
      confirmed.push([user, url.pathname, [...url.searchParams]]);
      res.writeHead(failing && turns.get(user) === 1 ? 200 : 201).end('{}');
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.closeAllConnections(); server.close(); });
    const { files, summary: budget } = compilePortableGatling(JSON.stringify({
      version: 1,
      execution: [{ executor: 'http', scenario: 'Orders', concurrency: 2, iterations: 3 }],
      scenarios: { Orders: scenario('http://127.0.0.1:' + server.address().port) },
    }));
    assert.deepEqual(Object.keys(files), ['load.yaml']);
    assert.equal(budget.requests, 12);
    await writeFile(join(cwd, 'load.yaml'), files['load.yaml'] +
      '\nsettings: ' + JSON.stringify({ 'artifacts-dir': output }) + '\n');
    // A project-local wrapper must never displace the trusted offline toolchain.
    await writeFile(join(cwd, 'mvnw'), '#!/bin/sh\nexit 88\n', { mode: 0o700 });
    const result = await run(process.execPath, [cli, '-n', 'load.yaml'], {
      cwd, timeout: 100000, signal: t.signal,
    }).then(out => ({ ...out, code: 0 }), err => err);
    const log = result.stdout + result.stderr;
    assert.equal(result.code, failing ? 1 : 0, log);
    assert.deepEqual([...turns.values()], [3, 3], log);
    assert.deepEqual(confirmed.sort(), expected.sort());
    const { stdout } = await run(process.execPath, [cli, 'inspect', output, '--tier=request'], { cwd });
    const { summary } = JSON.parse(stdout);
    assert.equal(summary.count, failing ? 10 : 12);
    assert.equal(summary.outcomes.failed_assertion, failing ? 4 : 0);
    assert.equal(summary.outcomes.failed_error_code, 0);
    const kpis = await readFile(join(output, 'maxoperf-kpis.ldjson'), 'utf8');
    assert.doesNotMatch(log + stdout + kpis, /rotated-private-/);
    const rows = kpis.trim().split('\n').map(JSON.parse);
    for (const label of ['listOrders', 'confirm']) {
      const matching = rows.filter(row => row.label === label && row.outcome === 'all');
      assert.ok(matching.every(row => row.sample_kind === 'request'));
      assert.equal(matching.reduce((n, row) => n + row.count, 0), failing && label === 'confirm' ? 4 : 6);
      assert.equal(matching.reduce((n, row) => n + row.fail, 0), failing ? 2 : 0);
    }
  });
}
