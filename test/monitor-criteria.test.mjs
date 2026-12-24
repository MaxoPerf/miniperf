// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { stringify } from 'yaml';
import { RunCriteria, CriteriaExit } from '../dist/run-criteria.js';

// The fixture plugins are unsigned and these tests are not about signing. Each test file runs in its own process.
process.env.MINIPERF_ALLOW_UNSIGNED_PLUGINS='1';

const rule = { source: 'queue', metric: 'lag', above: '1s' };
const monitor = (...criteria) => ({ module: 'monitoring', criteria });
const point = (ts, value, unit = 'milliseconds') => ({ source: 'queue', metric: 'lag', value, unit, ts });
const create = (services, onStop = () => {}, warning) =>
  new RunCriteria({ services, executions: [], reporting: [] }, onStop, undefined, warning);
const failure = (rule, message) => (err) => {
  assert.ok(err instanceof CriteriaExit);
  assert.equal(err.exitCode, 3);
  assert.deepEqual(err.position, { rule });
  assert.match(err.message, message);
  return true;
};

test('a strict monitor breach fails the shared verdict without stopping delivery, even after recovery', () => {
  for (const [unit, scale] of [
    ['milliseconds', 1],
    ['seconds', 1000],
  ]) {
    const stops = [];
    const c = create([{ module: 'passfail', criteria: ['fail>0'] }, monitor(rule)], (v) => stops.push(v));
    for (const [ts, value] of [
      [1, 0],
      [2, 999],
      [3, 1000],
    ])
      c.addMonitoring(point(ts, value / scale, unit));
    assert.equal(c.reports()[1].triggered, false);
    c.addMonitoring(point(4, 1001 / scale, unit));
    c.addMonitoring(point(5, 0, unit));
    assert.deepEqual(stops, []);
    assert.throws(() => c.finish(), failure(2, /queue.*lag.*1s/));
    assert.match(c.reports()[1].message, unit === 'seconds' ? /1\.001 seconds/ : /1001 milliseconds/);
  }
});

test('sustained checks use consecutive observations, reset on recovery and preserve equality', () => {
  const c = create([monitor({ ...rule, for: '2s' })]);
  for (const [t, v] of [
    [1, 1001],
    [2, 1000],
    [3, 1001],
    [4, 1001],
    [4, 1001],
  ])
    c.addMonitoring(point(t, v));
  assert.equal(c.reports()[0].triggered, false);
  c.addMonitoring(point(5, 1001));
  assert.throws(() => c.finish(), failure(1, /lag/));
  for (const [operator, triggered] of [
    ['above', false],
    ['below', false],
    ['at-least', true],
    ['at-most', true],
  ]) {
    const d = create([monitor({ source: 'queue', metric: 'lag', [operator]: '1s' })]);
    d.addMonitoring(point(1, 1, 'seconds'));
    assert.equal(d.reports()[0].triggered, triggered);
    if (triggered) assert.throws(() => d.finish(), failure(1, /lag/));
    else d.finish();
  }
});

test('missing evidence, invalid units, nonfinite values, gaps and late samples cannot pass required checks', () => {
  for (const supply of [
    () => {},
    (c) => c.addMonitoring({ ...point(1, 0), source: 'other' }),
    (c) => c.addMonitoring({ ...point(1, 0), metric: 'other' }),
    (c) => c.addMonitoring(point(1, 0, 'percent')),
    (c) => c.addMonitoring(point(1, NaN)),
    (c) => {
      c.addMonitoring(point(1, 0));
      c.addMonitoring(point(4, 0));
    },
    (c) => {
      c.addMonitoring(point(2, 0));
      c.addMonitoring(point(1, 0));
    },
  ]) {
    const c = create([monitor({ ...rule, 'max-gap': '2s' })]);
    supply(c);
    assert.throws(() => c.finish(), failure(1, /unavailable/));
    assert.equal(c.reports()[0].unavailable, true);
  }
  const c = create([monitor({ ...rule, required: false }), monitor(rule)]);
  c.addMonitoring(point(1, 0), 1);
  c.finish();
  assert.equal(c.reports()[0].unavailable, false);
  const optional = create([monitor({ ...rule, required: false })]);
  optional.addMonitoring(point(1, 5000));
  assert.throws(() => optional.finish(), failure(1, /lag/));
});

test('a failed poll is tolerated inside max-gap and latches only without one', () => {
  const tolerant = create([monitor({ ...rule, 'max-gap': '2s' })]);
  tolerant.addMonitoring(point(1, 0));
  tolerant.monitoringGap('queue', 'lag');
  tolerant.addMonitoring(point(3, 0));
  tolerant.finish();
  assert.equal(tolerant.reports()[0].unavailable, false);
  // Silence past the budget is still unavailable, whether it ends with a sample or with the run.
  const late = create([monitor({ ...rule, 'max-gap': '2s' })]);
  late.addMonitoring(point(1, 0));
  late.monitoringGap('queue', 'lag');
  late.addMonitoring(point(4, 0));
  assert.throws(() => late.finish(), failure(1, /unavailable/));
  const stale = create([monitor({ ...rule, 'max-gap': '2s' })]);
  stale.addMonitoring(point(1, 0));
  stale.monitoringGap('queue', 'lag');
  assert.throws(() => stale.finish(undefined, 5000), failure(1, /unavailable/));
  const strict = create([monitor(rule)]);
  strict.addMonitoring(point(1, 0));
  strict.monitoringGap('queue', 'lag');
  strict.addMonitoring(point(2, 0));
  assert.throws(() => strict.finish(), failure(1, /unavailable/));
});

test('monitor warnings and explicit stop are emitted once and stay scoped to the owning service', () => {
  const notices = [],
    stops = [];
  const c = create(
    [monitor({ ...rule, policy: 'warn' }), monitor({ ...rule, policy: 'stop' })],
    (v) => stops.push(v),
    (m) => notices.push(m),
  );
  c.addMonitoring(point(1, 1200));
  c.addMonitoring(point(2, 1200));
  assert.equal(notices.length, 1);
  assert.equal(stops.length, 0);
  c.addMonitoring(point(1, 1500), 1);
  c.addMonitoring(point(2, 1500), 1);
  assert.equal(stops.length, 1);
  assert.throws(() => c.finish(), failure(2, /lag/));
});

test('invalid criteria and incompatible declared units fail before dispatch', () => {
  for (const criteria of [
    rule,
    [null],
    [{ ...rule, below: 1 }],
    [{ ...rule, above: '1k' }],
    [{ ...rule, metric: '' }],
    [{ ...rule, for: '0ms' }],
    [{ ...rule, required: 'false' }],
    [{ ...rule, policy: 'skip' }],
    [{ ...rule, typo: 1 }],
  ]) {
    assert.throws(() => create([{ module: 'monitoring', criteria }]), /monitor/i);
  }
  assert.throws(
    () => create([{ ...monitor(rule), prometheus: [{ label: 'queue', metric: 'lag', unit: 'count' }] }]),
    /unit/i,
  );
});

test(
  'the CLI retains successful request evidence and exits 3 for a breached or missing monitor',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'monitor-criteria-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const server = createServer((req, res) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify([{ target: 'lag', datapoints: [[1001, 1]] }]));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((done) => server.close(done)));
    await writeFile(
      join(dir, 'input.jtl'),
      'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n',
    );
    const cli = resolve('dist/cli.js');
    const run = async (args) => promisify(execFile)(process.execPath, [cli, ...args], { cwd: dir, timeout: 10000 });
    for (const [metric, required, code] of [
      ['lag', true, 3],
      ['missing', true, 3],
      ['missing', false, 0],
    ]) {
      const out = join(dir, metric + required);
      const config = {
        settings: { 'artifacts-dir': out, 'check-interval': '30ms' },
        execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl', delay: '500ms' }],
        services: [
          {
            module: 'monitoring',
            graphite: [{ label: 'queue', address: 'http://127.0.0.1:' + server.address().port, metrics: ['lag'] }],
            criteria: [{ source: 'queue', metric, atLeast: 1001, required }],
          },
        ],
        reporting: [{ module: 'junit-xml', 'data-source': 'pass-fail', filename: join(out, 'checks.xml') }],
      };
      await writeFile(join(dir, 'run.yaml'), stringify(config));
      const result = await run(['-n', 'run.yaml']).catch((err) => err);
      assert.equal(result.code ?? 0, code, result.stdout + result.stderr);
      const record = JSON.parse(await readFile(join(out, 'miniperf-verdict.json'), 'utf8'));
      assert.equal(record.verdict.exit_code, code);
      const xml = await readFile(join(out, 'checks.xml'), 'utf8');
      assert.equal(xml.includes('<error '), code === 3);
      const inspect = await run(['inspect', out, '--plain']);
      assert.match(inspect.stdout, /all transactions 1, known failures 0/);
      if (code === 3) {
        assert.match(inspect.stdout, /Original run FAILED · exit 3/);
        assert.match(result.stdout + result.stderr, metric === 'lag' ? /queue.*lag.*1001/ : /unavailable/);
      }
    }
  },
);

test(
  'Prometheus CLI compares seconds and milliseconds against the same duration, including stale data',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'queue-lag-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let value, age;
    const queries = [];
    const server = createServer((req, res) => {
      queries.push(new URL(req.url, 'http://fixture').searchParams.get('query'));
      res.setHeader('content-type', 'application/json');
      res.end(
        JSON.stringify({
          status: 'success',
          data: { resultType: 'scalar', result: [Math.floor(Date.now() / 1000) - age, String(value)] },
        }),
      );
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((done) => server.close(done)));
    await writeFile(
      join(dir, 'input.jtl'),
      'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n',
    );
    for (const [reading, unit, stale, code] of [
      [999, 'milliseconds', 0, 0],
      [1, 'seconds', 0, 0],
      [1.001, 'seconds', 0, 3],
      [0, 'seconds', 120, 3],
    ]) {
      value = reading;
      age = stale;
      const out = join(dir, 'out-' + reading);
      const config = {
        settings: { 'artifacts-dir': out },
        execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl' }],
        services: [
          {
            ...monitor(rule),
            prometheus: [
              {
                label: 'queue',
                metric: 'lag',
                unit,
                query: 'queue_lag',
                logging: true,
                endpoint: 'http://127.0.0.1:' + server.address().port,
              },
            ],
          },
        ],
      };
      await writeFile(join(dir, 'run.yaml'), stringify(config));
      const result = await promisify(execFile)(process.execPath, [resolve('dist/cli.js'), '-n', 'run.yaml'], {
        cwd: dir,
        timeout: 10000,
      }).catch((err) => err);
      assert.equal(result.code ?? 0, code, result.stdout + result.stderr);
      const csv = await readFile(join(out, 'monitor-queue-lag.csv'), 'utf8');
      if (stale) {
        assert.match(result.stdout + result.stderr, /queue\.lag.*unavailable/);
        assert.equal(csv, 'ts,value,unit\n');
      } else {
        assert.ok(csv.includes(',' + reading + ',' + unit));
        if (code) assert.match(result.stdout + result.stderr, /queue\.lag > 1s.*1\.001 seconds/);
      }
    }
    assert.ok(queries.length >= 4 && queries.every((query) => query === 'queue_lag'));
  },
);

// integration feature: pluginContributions/monitorSources
test('direct sessions enforce host-only monitor grants and close the provider before a failed verdict', async (t) => {
  const { runSession } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  const dir = await mkdtemp(join(tmpdir(), 'monitor-session-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'input.jtl');
  await writeFile(file, 'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n');
  const config = {
    settings: { monitorPermissions: ['warehouse'] },
    execution: [{ executor: 'external-results-loader', 'data-file': file }],
    services: [{ ...monitor(rule), warehouse: [{ label: 'queue', metric: 'lag', unit: 'seconds' }] }],
  };
  let closed = 0,
    polled = 0;
  const options = {
    projectDir: dir,
    monitorSources: {
      warehouse: {
        create() {
          const poll = async () => {
            polled++;
            return 1.001;
          };
          poll.close = async () => {
            closed++;
          };
          return poll;
        },
      },
    },
  };
  await assert.rejects(runSession(compilePlan(config), config, options), /allow-monitor warehouse/);
  assert.equal(polled, 0);
  await assert.rejects(
    runSession(compilePlan(config), config, { ...options, monitorPermissions: ['warehouse'] }),
    failure(1, /queue\.lag > 1s/),
  );
  assert.ok(polled > 0);
  assert.equal(closed, 1);
});

test('monitor criteria cannot be dropped by remote provisioning or a provider alias', async () => {
  const { resolveBuiltinPlan } = await import('../dist/session.js');
  const { compilePlan } = await import('../dist/plan.js');
  for (const provisioning of ['cloud', 'maxoperf', 'remote']) {
    const config = {
      provisioning,
      modules: { remote: { class: 'vendor.modules.hosted.CloudProvisioning' } },
      execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl' }],
      services: [monitor(rule)],
    };
    assert.throws(() => resolveBuiltinPlan(compilePlan(config), config), /monitor criteria.*local/i);
  }
});

test('same-unit decimal durations compare exactly, and final evidence age uses the recorded run end', () => {
  const c = create([monitor({ ...rule, above: '1.001s' })]);
  c.addMonitoring(point(1, 1001));
  c.finish();
  const fractional = create([monitor({ ...rule, above: '0.03ms' })]);
  fractional.addMonitoring(point(1, 0.00003, 'seconds'));
  fractional.finish();
  const gap = create([monitor({ ...rule, maxGap: '1s' })]);
  gap.addMonitoring(point(1, 0));
  assert.throws(() => gap.finish(undefined, 2001), failure(1, /stale final sample/));
});

test(
  'the installed monitor SDK contribution requires a CLI grant and honors warn and stop policies',
  { timeout: 30000 },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'queue-plugin-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const pkg = join(dir, 'node_modules', 'queue-plugin');
    await mkdir(pkg, { recursive: true });
    await writeFile(
      join(pkg, 'package.json'),
      JSON.stringify({ name: 'queue-plugin', type: 'module', version: '1.0.0' }),
    );
    await writeFile(
      join(pkg, 'index.js'),
      `import {readFile} from 'node:fs/promises';
    export default {
      manifest:{id:'queue-plugin',packageVersion:'1.0.0',sdkVersion:'^0.1.0',
        configSchema:{type:'object',additionalProperties:false},hooks:[],sampleKinds:[],controls:[],capabilities:[]},
      contributions:{monitorSources:{local:{create(){
        return async signal=>Number(await readFile('lag.txt',{encoding:'utf8',signal}));
      }}}}
    };`,
    );
    await writeFile(join(dir, 'lag.txt'), '1001');
    await writeFile(
      join(dir, 'input.jtl'),
      'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,25,checkout,200,OK,true\n',
    );
    const kind = 'queue-plugin:local';
    for (const [flag, policy, code] of [
      [null, 'fail', 1],
      ['-allow-monitor', 'warn', 0],
      ['--allow-monitor', 'stop', 3],
    ]) {
      const out = join(dir, policy);
      const config = {
        settings: { 'artifacts-dir': out, plugins: ['queue-plugin'] },
        execution: [{ executor: 'external-results-loader', 'data-file': 'input.jtl' }],
        services: [
          { ...monitor({ ...rule, policy }), [kind]: [{ label: 'queue', metric: 'lag', unit: 'milliseconds' }] },
        ],
      };
      await writeFile(join(dir, 'run.yaml'), stringify(config));
      const args = [resolve('dist/cli.js'), '-n', ...(flag ? [flag, kind] : []), 'run.yaml'];
      const result = await promisify(execFile)(process.execPath, args, { cwd: dir, timeout: 10000 }).catch(
        (err) => err,
      );
      const output = result.stdout + result.stderr;
      assert.equal(result.code ?? 0, code, output);
      assert.match(output, flag ? /queue\.lag > 1s.*1001 milliseconds/ : /allow-monitor queue-plugin:local/);
    }
  },
);
