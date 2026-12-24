// tier: e2e
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { stringify } from 'yaml';
import { createBuiltinReporter } from '../dist/services.js';
import { ResultAggregator } from '../dist/results.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const execute = promisify(execFile);
async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'final-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    dir,
    async run(config) {
      await writeFile(join(dir, 'run.yml'), stringify(config));
      try {
        return { code: 0, ...(await execute(process.execPath, [cli, '-n', 'run.yml'], { cwd: dir })) };
      } catch (e) {
        return e;
      }
    },
  };
}
// feature: modules/functional-consolidator
test(
  'real pytest FinalStatus honors functional selection, case modes and available diagnostic traces',
  { skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST' },
  async (t) => {
    const { dir, run } = await project(t);
    await writeFile(
      join(dir, 'test_shop.py'),
      "import pytest\ndef test_pass(): pass\ndef test_fail(): assert 1 == 2, 'stock mismatch'\n@pytest.mark.skip(reason='fixture')\ndef test_skip(): pass\n@pytest.fixture\ndef unavailable(): raise RuntimeError('setup unavailable')\ndef test_broken(unavailable): pass\n",
    );
    const config = {
      settings: { 'artifacts-dir': 'out', aggregator: 'functional' },
      modules: {
        functional: { class: 'vendor.modules.functional.FunctionalAggregator' },
        pytest: { command: process.env.MINIPERF_TEST_PYTEST },
      },
      execution: [{ executor: 'pytest', scenario: { script: 'test_shop.py' } }],
    };
    for (const [mode, opts] of [
      ['default', {}],
      ['all', { 'report-tests': 'all' }],
      ['quiet', { 'report-tests': 'all', 'print-stacktrace': false }],
    ]) {
      const { code, stdout } = await run({ ...config, reporting: [{ module: 'final-stats', ...opts }] });
      assert.equal(code, 0, stdout);
      assert.match(stdout, /pytest native exit 1 with 2 failed or broken cases/);
      assert.match(stdout, /Total: 4 tests/);
      assert.doesNotMatch(stdout, /Request label stats:|Samples count:/);
      if (mode === 'default') {
        assert.match(stdout, /WARNING: Test test_shop.test_fail failed:[^\n]*stock mismatch/);
        assert.match(stdout, /WARNING: Test test_shop.test_broken failed:/);
        assert.doesNotMatch(stdout, /Test test_shop.test_pass/);
      } else {
        for (const [name, status] of [
          ['pass', 'PASSED'],
          ['fail', 'FAILED'],
          ['skip', 'SKIPPED'],
          ['broken', 'BROKEN'],
        ])
          assert.match(stdout, new RegExp('Test test_shop.test_' + name + ' - ' + status));
        assert.equal(stdout.includes('Stacktrace:'), mode === 'all');
      }
    }
    const criterion = await run({
      ...config,
      reporting: [{ module: 'final-stats' }, { module: 'passfail', criteria: ['fail>0'] }],
    });
    assert.equal(criterion.code, 3, criterion.stdout);
    const performance = await run({
      ...config,
      settings: { 'artifacts-dir': 'performance' },
      reporting: [{ module: 'final-stats' }],
    });
    assert.equal(performance.code, 1);
    assert.match(performance.stdout, /Samples count: 3/);
    assert.doesNotMatch(performance.stdout, /Total: 4 tests/);
  },
);

test(
  'functional pytest distinguishes reported fixture failure, collection failure, no tests and lost child',
  {
    skip: !process.env.MINIPERF_TEST_PYTEST && 'Set MINIPERF_TEST_PYTEST',
  },
  async (t) => {
    const { dir, run } = await project(t);
    const conf = {
      settings: { 'artifacts-dir': 'out', aggregator: 'functional-consolidator' },
      modules: { pytest: { command: process.env.MINIPERF_TEST_PYTEST } },
      execution: [{ executor: 'pytest', scenario: { script: 'test_status.py' } }],
      reporting: [{ module: 'final-stats' }],
    };
    const cases = [
      [
        "import pytest\n@pytest.fixture\ndef resource(): raise RuntimeError('not ready')\ndef test_one(resource): pass",
        0,
        /pytest native exit 1 with 1 failed or broken case/,
      ],
      ['import unavailable_final_status_dependency', 1, /pytest exited 2/],
      ['def helper(): return 42', 1, /pytest exited 5/],
      ['import os\ndef test_lost(): os._exit(7)', 1, /pytest exited 7/],
    ];
    for (const [source, code, log] of cases) {
      await writeFile(join(dir, 'test_status.py'), source + '\n');
      const result = await run(conf);
      assert.equal(result.code, code, result.stdout);
      assert.match(result.stdout, log);
    }
  },
);

// integration feature: modules/final-stats
test('cloud FinalStatus prints and dumps the totals of a finished run', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'final-cloud-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const output = [];
  const cloud = {
    aggregate: {
      durationMs: 12000,
      latencyBars: [{ name: 'p50', value: 150 }, { name: 'p99', value: 900 }],
      requestStats: [
        { label: 'COMBINED', kind: 'transaction', samples: 4, errorCount: 1, avgResponseMs: 200, p90Ms: 400, p95Ms: 500 },
        { label: 'cart', kind: 'transaction', samples: 2, errorCount: 1, avgResponseMs: 300, p90Ms: 450, p95Ms: 500 },
        { label: 'cart', kind: 'request', samples: 9, errorCount: 0 },
      ],
    },
    errors: { items: [{ label: 'cart', errorKey: '503', count: 1, sampleMessages: ['Unavailable'] }] },
    reportUrl: 'https://app.example/runs/run-0000000001',
  };
  await createBuiltinReporter('final-stats', { 'failed-labels': true, 'dump-csv': 'run.csv', 'dump-xml': 'run.xml' }, {
    cloudReport: () => cloud, provisioning: 'cloud', projectDir: dir, artifactsDir: dir, results: new ResultAggregator(),
    durationSeconds: () => 1, output: (line) => output.push(line),
  }).flush({});
  const stdout = output.join('\n');
  assert.match(stdout, /Samples count: 4, 25.00% failures/);
  assert.match(stdout, /Average response time: 0.200s/);
  assert.match(stdout, /Percentile 50%: 0.150s/);
  assert.match(stdout, /Percentile 99%: 0.900s/);
  assert.match(stdout, /ALL \| FAIL \| 75.00% \| 0.200 \| Unavailable/);
  assert.match(stdout, /cart \| FAIL \| 50.00% \| 0.300 \| Unavailable/);
  assert.match(stdout, /1 failed samples: cart/);
  const csv = await readFile(join(dir, 'run.csv'), 'utf8');
  assert.match(csv, /^label,throughput,succ,fail,/);
  assert.match(csv, /\ncart,2,1,1,/);
  const xml = await readFile(join(dir, 'run.xml'), 'utf8');
  assert.ok(xml.includes('<ReportURL>' + cloud.reportUrl + '</ReportURL>'));
  assert.match(xml, /<TestDuration>12.0<\/TestDuration>/);
});
