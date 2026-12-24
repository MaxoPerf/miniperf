// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { replayExecutors } from '../dist/executors/replay.js';
import { replayFormats } from '@maxoperf/miniperf';

const loader = 'external-results-loader';
const epoch = 1700000000;
const phout = '1700000000.005\tshop\t12500\t2000\t500\t5000\t5000\t0\t25\t50\t0\t503';
const phantom = { worker: 'one', format: 'phantom-phout', file: 'phout', offsetMs: 5 };
const kpi = {
  schema_version: 1,
  source_kind: 'kpi',
  timestamp: epoch,
  scenario_id: 'native',
  scenario_ref: 'cart',
  executor: 'jmeter',
  label: 'checkout',
  sample_kind: 'transaction',
  outcome: 'all',
  count: 3,
  succ: 2,
  fail: 1,
  sum_rt_ms: 12,
  sumsq_rt_ms: 66,
  min_rt_ms: 1,
  max_rt_ms: 7,
  rt_hist: { 1: 1, 4: 1, 7: 1 },
  concurrency: 2,
  concurrency_partitions: [{ partition_id: 'p', timestamp_ms: epoch * 1000 + 5, sequence: 1, value: 2 }],
};
const error = {
  schema_version: 1,
  source_kind: 'error',
  timestamp: epoch,
  scenario_id: 'native',
  scenario_ref: 'cart',
  executor: 'jmeter',
  label: 'checkout',
  aggregation: '1s',
  errorType: 'error',
  responseCode: '503',
  responseMessage: 'token=PRIVATE',
  sample_count: 1,
};
const master = {
  kind: 'worker',
  worker: 'node',
  users: 2,
  errors: {},
  stats: [
    {
      method: 'GET',
      name: 'books',
      num_requests: 3,
      num_failures: 0,
      num_reqs_per_sec: { [epoch]: 3 },
      num_fail_per_sec: {},
      total_response_time: 70,
      total_content_length: 40,
    },
  ],
};
const lines = (...rows) => rows.map((row) => JSON.stringify(row) + '\n').join('');

async function fixture(t) {
  const cwd = await mkdtemp(join(await realpath(tmpdir()), 'mp-index-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const save = (file, data) => writeFile(join(cwd, file), data);
  await save('phout', phout);
  const events = [];
  const ctx = {
    signal: t.signal,
    async emit(row) {
      events.push(row);
    },
  };
  async function replay(shards, format) {
    await save('index.json', JSON.stringify({ version: 1, format, shards }));
    const reader = replayExecutors[loader].create(
      {
        projectDir: cwd,
        scenarioId: 's',
        scenarioName: 'shop',
        scenario: { 'data-file': 'index.json', 'data-format': 'manifest-v1' },
      },
      ctx,
    );
    try {
      while (!(await reader.check(ctx))) t.signal.throwIfAborted();
    } finally {
      reader.shutdown();
    }
  }
  const run = (...args) =>
    promisify(execFile)(process.execPath, [join(import.meta.dirname, '../dist/cli.js'), ...args], {
      cwd,
      signal: t.signal,
      timeout: 15000,
    });
  return { cwd, save, replay, events, run };
}

test('every discoverable file reader accepts completed shards', () => {
  const { manifest, explicit, detected } = replayFormats();
  assert.deepEqual(
    [...manifest.formats].sort(),
    [...explicit, ...detected].filter((f) => f !== manifest.format).sort(),
  );
});

// integration feature: executors/remote-selenium
for (const format of ['remote-pytest', 'remote-selenium', 'remote-playwright']) {
  test(format + ' reconciles its pinned sibling before publishing mixed Phantom results', async (t) => {
    const { save, replay, events } = await fixture(t);
    const startTime = new Date(epoch * 1000).toISOString();
    const xml = '<testsuite timestamp="' + startTime + '"><testcase name="cart" time="0.025"/></testsuite>';
    const json = {
      suites: [
        {
          specs: [
            {
              title: 'cart',
              tests: [{ expectedStatus: 'passed', results: [{ startTime, status: 'passed', duration: 25 }] }],
            },
          ],
        },
      ],
    };
    const playwright = format === 'remote-playwright';
    const name = playwright ? 'report.json' : 'report.xml';
    const shards = [phantom, { worker: 'two', file: 'cases.ndjson', format }];
    await save('cases.ndjson', lines(playwright ? json : xml));
    await assert.rejects(replay(shards));
    await save(name, 'PRIVATE');
    await assert.rejects(replay(shards), (e) => !e.message.includes('PRIVATE'));
    assert.deepEqual(events, []);
    await save(name, playwright ? JSON.stringify(json) : xml);
    await replay(shards);
    const samples = events.filter((e) => e.kind === 'observation');
    assert.deepEqual(
      samples.map((e) => [e.workerId, e.timestamp - epoch * 1000, e.label, e.elapsedMs, e.outcome]),
      [
        ['two', 0, 'cart', 25, 'passed'],
        ['one', 10, 'shop', 12.5, 'failed_error_code'],
      ],
    );
    const row = samples[1];
    assert.deepEqual(
      [row.responseCode, row.bytes, row.connectMs, row.latencyMs, row.evidenceAvailability],
      ['503', 50, 2, 5, 'unavailable'],
    );
  });
}

test('aggregates retain counted populations and gauge clocks through CLI and SDK replay', async (t) => {
  const { cwd, save, replay, events, run } = await fixture(t);
  await save('west', lines(kpi, error));
  await save('east', lines(kpi));
  await save('master', lines(master));
  const shards = [
    { worker: 'west', file: 'west', offsetMs: 1000 },
    { worker: 'east', file: 'east', 'offset-ms': 1000 },
    { worker: 'master', file: 'master', format: 'locust-workers', offsetMs: -1000 },
  ];
  await replay(shards, 'miniperf-ldjson');
  assert.deepEqual(
    events.map((e) => [e.workerId, e.kind, e.row.timestamp - epoch, e.row.count]),
    [
      ['master', 'replay-aggregate', -1, 3],
      ['west', 'replay-aggregate', 1, 3],
      ['west', 'replay-error', 1, undefined],
      ['east', 'replay-aggregate', 1, 3],
    ],
  );
  assert.doesNotMatch(JSON.stringify(events), /PRIVATE/);
  for (const e of events) {
    assert.equal(e.timestamp, e.row.timestamp * 1000);
    if (e.kind === 'replay-aggregate')
      assert.equal(e.row.concurrency_partitions[0].timestamp_ms, e.timestamp + (e.workerId === 'master' ? 0 : 5));
  }
  for (const style of ['camel', 'kebab']) {
    const yaml =
      'execution:\n  - executor: external-results-loader\n    scenario: shop\nscenarios:\n  shop:\n    dataFormat: manifest-v1\n    dataFile: index.json\n';
    await save(
      'run.yaml',
      style === 'camel' ? yaml : yaml.replace('dataFormat', 'data-format').replace('dataFile', 'data-file'),
    );
    await run('-n', '-q', '-o', 'settings.artifactsDir=' + style, 'run.yaml');
    const { summary } = JSON.parse((await run('inspect', style, '--tier=transaction')).stdout);
    assert.equal(summary.count, 6);
    assert.equal(summary.p95Ms, 7);
    assert.equal(JSON.parse((await run('inspect', style, '-tier=request')).stdout).summary.count, 3);
    const saved = await readFile(join(cwd, style, 'maxoperf-errors.ldjson'), 'utf8');
    assert.equal(JSON.parse(saved).sample_count, 1);
    assert.doesNotMatch(saved, /PRIVATE/);
  }
});

test('one invalid shard prevents all publication including previously parsed rows', async (t) => {
  const { save, replay, events } = await fixture(t);
  const first = { worker: 'first', file: 'valid', format: 'miniperf-ldjson' };
  await save('valid', lines(kpi));
  await assert.rejects(replay([first, phantom]), /aggregate/i);
  for (const [format, data, offsetMs] of [
    ['phantom-phout', phout + '\nmalformed'],
    ['locust-workers', lines(master) + '{'],
    ['miniperf-ldjson', lines(kpi), 1],
    ['miniperf-ldjson', lines(error)],
    ['miniperf-ldjson', lines({ ...kpi, timing_unavailable: true })],
    ['miniperf-ldjson', lines(kpi, { ...kpi, count: 9 })],
    ['miniperf-ldjson', lines(kpi, { ...error, sample_count: 0.5 })],
  ]) {
    await save('bad', data);
    await assert.rejects(
      replay([format === 'phantom-phout' ? phantom : first, { worker: 'bad', file: 'bad', format, offsetMs }]),
    );
    assert.deepEqual(events, []);
  }
});

test('CLI reimports the original Phantom KPI and error streams, preserving the failing criterion', async (t) => {
  const { save, run, cwd } = await fixture(t);
  await save('phout', phout.replace('shop', 'browse').replace('503', '200') + '\n' + phout);
  await save(
    'run.yaml',
    `execution:
  - executor: external-results-loader
    scenario: shop
scenarios:
  shop:
    dataFormat: manifest-v1
    dataFile: index.json
reporting:
  - module: passfail
    criteria:
      - {subject: fail, condition: ">", threshold: 0}
`,
  );
  let original;
  for (const [out, shard] of [
    ['original', phantom],
    [
      'again',
      {
        worker: 'one',
        format: 'miniperf-ldjson',
        files: ['original/maxoperf-kpis.ldjson', 'original/maxoperf-errors.ldjson'],
      },
    ],
  ]) {
    await save('index.json', JSON.stringify({ version: 1, shards: [shard] }));
    await assert.rejects(run('-n', '-q', '-o', 'settings.artifactsDir=' + out, 'run.yaml'), { code: 3 });
    const { summary } = JSON.parse((await run('inspect', out, '--tier=transaction')).stdout);
    assert.deepEqual([summary.count, summary.knownFailures, summary.p95Ms], [2, 1, 12]);
    const errors = (await readFile(join(cwd, out, 'maxoperf-errors.ldjson'), 'utf8'))
      .trim()
      .split('\n')
      .map(JSON.parse);
    assert.equal(errors.filter((e) => e.label === 'shop' && e.responseCode === '503').length, 1);
    original ??= summary;
    assert.deepEqual(summary, original);
  }
});

test('aggregate workers keep native identity, deduplicate retries and reject conflicting identities', async (t) => {
  const { save, replay, events } = await fixture(t);
  const original = { ...kpi, run_id: 'run', runner_id: 'runner' };
  const worker = { worker: 'west', file: 'west' };
  await save('west', lines(original, original));
  for (const row of [
    { ...original, label: 'other' },
    { ...original, runner_id: 'other', run_id: 'later' },
    { ...original, runner_id: 'other', timestamp: -1, concurrency_partitions: undefined },
  ]) {
    await save('east', lines(row));
    await assert.rejects(replay([worker, { worker: 'east', file: 'east', offsetMs: 1000 }], 'miniperf-ldjson'));
    assert.deepEqual(events, []);
  }
  await replay([worker], 'miniperf-ldjson');
  assert.equal(events.length, 1);
  assert.deepEqual(events[0].row, original);
});
