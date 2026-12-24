// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { parseCsvRows } from '../dist/csv.js';
import { apiNativePlan } from '../dist/journey/api-native-plan.js';
import { startApiRuntimeBridge } from '../dist/journey/api-runtime-bridge.js';
import { jmeterApiExport } from '../dist/executors/load/jmeter-api-export.js';
import { jmeterRuntimePlugin } from '../dist/executors/load/jmeter-runtime-plugin.js';

const step = {
  id: 'catalog',
  method: 'GET',
  url: 'http://127.0.0.1:8080/books?tag=a&tag=b',
  status: 200,
  assertions: [],
};
const plan = { scenario: 'Orders', users: 2, iterations: 2, steps: [step] };
const checks = [
  { id: 'valid', instruction: 'Is the result valid?' },
  { id: 'in.stock', instruction: 'Is the book in stock?' },
];

test('JMeter API export is deterministic and includes exactly the live bridge dependency', () => {
  const deterministic = jmeterApiExport(plan, 1500);
  assert.deepEqual(Object.keys(deterministic), ['main.jmx']);
  assert.doesNotMatch(deterministic['main.jmx'], /JSR223|groovy|MINIPERF_RUNTIME/);
  assert.match(deterministic['main.jmx'], /books\?tag=a&amp;tag=b/);
  const live = { ...plan, steps: [{ ...step, assertions: checks }] };
  const files = jmeterApiExport(live, 1500);
  assert.deepEqual(files, jmeterApiExport(live, 1500));
  assert.deepEqual(Object.keys(files).sort(), ['main.jmx', 'runtime.groovy']);
  assert.equal(files['runtime.groovy'], jmeterRuntimePlugin(['valid', 'in.stock'], 1500));
  assert.equal(files['main.jmx'].match(/<JSR223Assertion /g)?.length, 2);
  assert.equal(files['main.jmx'].match(/<ResponseAssertion /g)?.length, 1);
  for (const { instruction } of checks) assert.ok(!JSON.stringify(files).includes(instruction));
  // Without this the asynchronous stop can lose to the main thread groups.
  assert.match(files['main.jmx'], /ctx\.getEngine\(\)\.@running = false/);
});

test('reject JMeter expression injection and invalid request literals before emitting any project', () => {
  const expr = '${__P(injected,1)}';
  for (const scenario of [expr, 'bad\0name', '\ud800'])
    assert.throws(() => jmeterApiExport({ ...plan, scenario }, 1000));
  for (const changes of [
    { method: expr },
    { id: expr },
    { url: step.url + expr },
    { url: 'http://user:pass@127.0.0.1/' },
    { url: 'http://127.0.0.1/#fragment' },
    { url: 'http://%24%7Bname%7D/' },
    { status: expr },
    { status: 600 },
    { method: 'GET\r\n' },
    { assertions: [{ id: expr, instruction: 'hidden' }] },
  ]) {
    assert.throws(() => jmeterApiExport({ ...plan, steps: [{ ...step, ...changes }] }, 1000));
  }
  for (const changes of [{ users: expr }, { iterations: -1 }, { steps: [] }])
    assert.throws(() => jmeterApiExport({ ...plan, ...changes }, 1000));
});

const jmeter = process.env.MINIPERF_JMETER_PATH;
const native = { timeout: 75000, skip: !jmeter && 'Requires native JMeter' };
async function fixture(t, handler) {
  const calls = [];
  const server = createServer((req, res) => {
    calls.push([req.method, req.url]);
    handler(req, res, calls.length);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  return { calls, base: 'http://127.0.0.1:' + server.address().port };
}
async function replay(t, source, environment = {}) {
  const cwd = await mkdtemp(join(tmpdir(), 'jmeter-export-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const project = join(cwd, 'project');
  const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
  const { scenario, users, iterations, steps } = source;
  const yaml = JSON.stringify({
    version: 1,
    execution: [{ executor: 'http', scenario, concurrency: users, iterations }],
    scenarios: {
      [scenario]: {
        steps: steps.flatMap(({ id, assertions, ...request }) => [
          { id, request },
          ...assertions.map((check) => ({
            id: check.id,
            ai: { mode: 'runtime', action: 'assert', instruction: check.instruction },
          })),
        ]),
      },
    },
  });
  const files = jmeterApiExport(apiNativePlan(yaml), 10000);
  await writeFile(join(cwd, 'api.yaml'), yaml);
  const compiled = await promisify(execFile)(
    process.execPath,
    [cli, 'compile', 'api.yaml', '--executor', 'jmeter', '--output', 'project', '--json'],
    {
      cwd,
      timeout: 30000,
      signal: t.signal,
      env: { PATH: process.env.PATH, HOME: cwd, TMPDIR: cwd },
    },
  );
  // The CLI additionally writes the native export source map (0a9fcec).
  assert.deepEqual(JSON.parse(compiled.stdout).files.sort(), [...Object.keys(files), 'source-map.json'].sort());
  for (const [name, content] of Object.entries(files))
    assert.equal(await readFile(join(project, name), 'utf8'), content);
  // A file in the launch directory cannot replace the exported assertion.
  await writeFile(join(cwd, 'runtime.groovy'), "throw new Error('wrong runtime')");
  const { stdout, stderr } = await promisify(execFile)(
    jmeter,
    [
      '-n',
      '-t',
      'project/main.jmx',
      '-l',
      'results.jtl',
      '-j',
      'jmeter.log',
      '-Jjmeter.save.saveservice.assertion_results_failure_message=true',
    ],
    {
      cwd,
      timeout: 60000,
      signal: t.signal,
      env: {
        PATH: process.env.PATH,
        JAVA_HOME: process.env.JAVA_HOME,
        HOME: cwd,
        TMPDIR: cwd,
        HEAP: '-Xms64m -Xmx256m',
        JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2',
        ...environment,
      },
    },
  );
  const log = await readFile(join(cwd, 'jmeter.log'), 'utf8');
  const results = await readFile(join(cwd, 'results.jtl'), 'utf8');
  if (environment.MINIPERF_RUNTIME_TOKEN)
    assert.ok(!(log + results + stdout + stderr).includes(environment.MINIPERF_RUNTIME_TOKEN));
  const [columns, ...rows] = parseCsvRows(results, true, 'JMeter results');
  return rows.map((fields) =>
    Object.fromEntries(
      ['label', 'success', 'responseCode', 'failureMessage'].map((key) => [key, fields[columns.indexOf(key)]]),
    ),
  );
}

test(
  'native JMeter keeps exact URL bytes, does not follow redirects and gates later requests by status',
  native,
  async (t) => {
    const { calls, base } = await fixture(t, (req, res, n) => {
      if (n === 1) res.writeHead(404).end();
      else if (req.method !== 'GET') res.writeHead(200).end();
      else res.writeHead(302, { Location: '/unreviewed' }).end();
    });
    const path = '/books/a%2Fb?tag=one&tag=two&empty=&name=red%20book';
    const samples = await replay(t, {
      ...plan,
      users: 1,
      iterations: 1,
      steps: [
        { ...step, id: 'missing', url: base + path, status: 404 },
        { ...step, id: 'create', method: 'POST', url: base + '/create?draft=true' },
        { ...step, id: 'update', method: 'PUT', url: base + '/update' },
        { ...step, id: 'remove', method: 'DELETE', url: base + '/remove' },
        { ...step, id: 'redirect', url: base + '/redirect' },
        { ...step, id: 'later', url: base + '/later' },
      ],
    });
    assert.deepEqual(calls, [
      ['GET', path],
      ['POST', '/create?draft=true'],
      ['PUT', '/update'],
      ['DELETE', '/remove'],
      ['GET', '/redirect'],
    ]);
    assert.deepEqual(
      samples.map((row) => [row.label, row.responseCode, row.success]),
      [
        ['missing', '404', 'true'],
        ['create', '200', 'true'],
        ['update', '200', 'true'],
        ['remove', '200', 'true'],
        ['redirect', '302', 'false'],
      ],
    );
  },
);

test(
  'native JMeter keeps runtime grants bound to users and iterations and skips checks after a failure',
  native,
  async (t) => {
    const { calls, base } = await fixture(t, (req, res, n) => {
      res.setHeader('content-type', 'application/json');
      if (req.url === '/stock') res.writeHead(404).end(JSON.stringify({ available: n <= 2 }));
      else res.writeHead(502).end('{}');
    });
    const scenario = 'Orders & "stock" <17>';
    const decision = { id: 'extra', instruction: 'Should never run' };
    const receipts = [],
      evaluations = [];
    const bridge = await startApiRuntimeBridge({
      signal: t.signal,
      allowRuntime: true,
      parallelism: 4,
      maxCalls: 12,
      maxCallsPerUser: 6,
      steps: [...checks, decision].map(({ id, instruction }) => ({ scenario, stepId: id, instruction })),
      onReceipt: (receipt) => receipts.push(receipt),
      provider: {
        async decideApi(instruction, { observationId, response }) {
          evaluations.push({ instruction, response });
          return {
            kind: 'assertion',
            schemaVersion: 2,
            observationId,
            outcome: JSON.parse(response.body).available ? 'pass' : 'fail',
          };
        },
      },
    });
    t.after(() => bridge.close());
    const samples = await replay(
      t,
      {
        ...plan,
        scenario,
        steps: [
          { ...step, url: base + '/stock', status: 404, assertions: checks },
          { ...step, id: 'wrongCode', url: base + '/status', status: 200, assertions: [decision] },
          { ...step, id: 'omitted', url: base + '/later' },
        ],
      },
      bridge.environment,
    );
    assert.equal(calls.filter(([, url]) => url === '/stock').length, 4);
    assert.equal(calls.filter(([, url]) => url === '/status').length, 2);
    assert.ok(calls.every(([method, url]) => method === 'GET' && url !== '/later'));
    assert.equal(samples.length, 6);
    assert.equal(samples.filter((s) => s.success === 'true').length, 2);
    assert.equal(samples.filter((s) => s.failureMessage === 'MiniPerf runtime assertion failed').length, 2);
    assert.equal(samples.filter((s) => s.label === 'wrongCode' && s.success === 'false').length, 2);
    assert.deepEqual(
      receipts
        .filter((r) => r.stepId === 'valid')
        .map((r) => [r.vu, r.iteration])
        .sort(),
      [
        [1, 0],
        [1, 1],
        [2, 0],
        [2, 1],
      ],
    );
    assert.equal(receipts.filter((r) => r.stepId === 'in.stock' && r.outcome === 'passed').length, 2);
    assert.equal(receipts.filter((r) => r.outcome === 'assertion_failed').length, 2);
    assert.equal(evaluations.length, 6);
    assert.ok(evaluations.every((e) => e.response.status === 404 && e.instruction !== decision.instruction));
  },
);

test('native JMeter fails before target traffic when an API runtime grant is missing', native, async (t) => {
  const { calls, base } = await fixture(t, (_, res) => res.end('unexpected'));
  const samples = await replay(t, { ...plan, steps: [{ ...step, url: base + '/unapproved', assertions: checks }] });
  assert.deepEqual(calls, []);
  assert.equal(samples.length, 1);
  assert.equal(samples[0].success, 'false');
  assert.equal(samples[0].label, 'Check MiniPerf runtime');
});
