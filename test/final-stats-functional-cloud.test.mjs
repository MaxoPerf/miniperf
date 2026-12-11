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
import {providerWorkloadType} from '../dist/display-names.js';
import { stringify } from 'yaml';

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
        functional: { class: 'bzt.modules.functional.FunctionalAggregator' },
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

test('cloud FinalStatus uses provider totals, report URL and authenticated table export with ALL first', async (t) => {
  const { dir, run } = await project(t),
    calls = [];
  let dump = {
    Summary: 'Label,Requests\ncart,2\n,4',
    Errors: 'Label,Count\ncart,1',
    Private: 'Label,"Token"\n"cart, checkout","private-token-value,part"',
  };
  const data = {
    '/api/v4/tests/7': { id: 7 },
    '/api/v4/tests/7/start': { id: 9 },
    '/api/v4/masters/9/status': { progress: 140 },
    '/api/v4/masters/9/full': { sessions: [] },
    '/api/v4/masters/9/reports/aggregatereport/data': [
      { labelName: 'cart', samples: 2, errorsCount: 1, avgResponseTime: 300, '95line': 500, '99line': 500 },
      { labelName: 'ALL', samples: 4, errorsCount: 1, avgResponseTime: 200, '95line': 500, '99line': 500 },
      { labelName: 'unknown', samples: 2 },
    ],
    '/api/v4/masters/9/reports/errorsreport/data?noDataError=false': [
      { _id: 'cart', errors: [{ m: 'Unavailable '+providerWorkloadType.toUpperCase(), rc: '503', count: 1 }], assertions: [] },
    ],
  };
  const server = createServer((req, res) => {
    calls.push([req.method, req.url, req.headers['x-api-key']]);
    const key = new URL(req.url, 'http://localhost');
    const value = key.pathname === '/api/v4/data/dump' ? dump : data[req.url];
    res.writeHead(value === undefined ? 404 : 200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ result: value }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(
    () =>
      new Promise((r) => {
        server.close(r);
        server.closeAllConnections();
      }),
  );
  const address = 'http://127.0.0.1:' + server.address().port;
  const config = {
    settings: { 'artifacts-dir': 'out' },
    provisioning: 'cloud',
    modules: { cloud: { address, token: 'fixture', 'test-id': 7 } },
  };
  const { code, stdout, stderr } = await run({
    ...config,
    reporting: [
      {
        module: 'final-stats',
        'failed-labels': true,
        'dump-csv': 'provider.csv',
        'dump-xml': 'provider.xml',
      },
    ],
  });
  assert.equal(code, 0, stdout);
  assert.match(stdout, /Samples count: 4, 25.00% failures/);
  assert.ok(![stdout,stderr].some(out=>out.toLowerCase().includes(providerWorkloadType)));
  assert.ok(!(await readFile(join(dir,'out','miniperf.log'),'utf8')).toLowerCase().includes(providerWorkloadType));
  const retained=(await readdir(join(dir,'out'))).find(file=>file.startsWith('provider-errors'));
  assert.equal(JSON.parse(await readFile(join(dir,'out',retained),'utf8'))[0].errors[0].m,'Unavailable '+providerWorkloadType.toUpperCase());
  assert.match(stdout,/Unavailable \[external\]/);
  assert.match(stdout, /ALL \| FAIL \| 75.00% \| 0.200/);
  assert.match(stdout, /cart \| FAIL \| 50.00% \| 0.300 \| Unavailable/);
  assert.match(stdout, /unknown \| UNKNOWN \| unavailable \| unavailable/);
  assert.match(stdout, /1 failed samples: cart/);
  assert.doesNotMatch(stdout, /failed samples: ALL/);
  assert.equal(
    await readFile(join(dir, 'provider.csv'), 'utf8'),
    'Summary,,\r\nLabel,Requests\r\nALL,4\r\ncart,2\r\nErrors,,\r\nLabel,Count\r\ncart,1\r\nPrivate,,\r\nLabel,Token\r\n"cart, checkout",********\r\n',
  );
  const xml = await readFile(join(dir, 'provider.xml'), 'utf8');
  assert.ok(xml.includes('<ReportURL>' + address + '/app/#/masters/9</ReportURL>'));
  assert.doesNotMatch(xml, /<TestDuration>/);
  assert.deepEqual(
    calls.filter(([, url]) => url.startsWith('/api/v4/data/dump')),
    [['GET', '/api/v4/data/dump?masterId=9&fileName=provider', 'fixture']],
  );
  dump = { Summary: 42 };
  const invalid = await run({ ...config, reporting: [{ module: 'final-stats', 'dump-csv': 'invalid.csv' }] });
  assert.equal(invalid.code, 1);
  await assert.rejects(readFile(join(dir, 'invalid.csv')), { code: 'ENOENT' });
  const before = calls.length;
  const detached = await run({
    ...config,
    modules: { cloud: { ...config.modules.cloud, detach: true } },
    reporting: [{ module: 'final-stats', 'dump-csv': 'detached.csv' }],
  });
  assert.equal(detached.code, 0, detached.stdout);
  assert.ok(calls.slice(before).every(([, url]) => !url.includes('/data/')));
  await assert.rejects(readFile(join(dir, 'detached.csv')), { code: 'ENOENT' });
});
