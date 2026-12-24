// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const cli = join(import.meta.dirname, '../dist/cli.js');
const second = 1700000000;
const request = { name: 'catalog', method: 'GET' };

function delta(worker, users, counts, bytes, duration, failed = false) {
  return {
    kind: 'worker', worker, users,
    stats: [{
      ...request, num_requests: counts.reduce((a, b) => a + b), num_none_requests: 0,
      num_reqs_per_sec: Object.fromEntries(counts.map((n, i) => [second + i, n])),
      num_failures: Number(failed), num_fail_per_sec: failed ? { [second]: 1 } : {},
      total_content_length: bytes, total_response_time: duration,
    }],
    errors: failed ? { one: { ...request, error: 'Unavailable token=fixture-private', occurrences: 1 } } : {},
  };
}

test('Locust master replay conserves late deltas and evaluates request failures without inventing percentiles',
  { timeout: 60000 }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'locust-worker-replay-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const run = (...args) => promisify(execFile)(process.execPath, [cli, ...args],
      { cwd, signal: t.signal, timeout: 15000 });
    const deltas = [
      delta('east', 2, [2, 1], 7, 90),
      delta('west', 1, [2], 4, 60, true),
      // A shutdown report adds counts for an earlier second and replaces only east's gauge.
      delta('east', 1, [1], 1, 90),
    ];
    await writeFile(join(cwd, 'workers.jsonl'), deltas.map(row => JSON.stringify(row)).join('\n') + '\n');

    for (const [out, scenario, threshold] of [
      ['camel', { dataFormat: 'locust-workers', dataFile: 'workers.jsonl' }, 1],
      ['kebab', { 'data-format': 'locust-workers', 'data-file': 'workers.jsonl' }, 0],
    ]) {
      const plan = {
        settings: { artifactsDir: out },
        execution: [{ executor: 'external-results-loader', scenario: 'shop' }],
        scenarios: { shop: scenario },
        reporting: [{ module: 'passfail', criteria: [{ tier: 'request', subject: 'fail', condition: '>', threshold }] }],
      };
      await writeFile(join(cwd, 'run.yaml'), stringify(plan));
      const result = await run('-n', '-q', 'run.yaml').then(r => ({ ...r, code: 0 }), e => e);
      assert.equal(result.code, threshold === 0 ? 3 : 0, result.stdout + result.stderr);

      const { stdout } = await run('inspect', out, '--tier=request');
      const { summary } = JSON.parse(stdout);
      assert.equal(summary.count, 6);
      assert.equal(summary.knownFailures, 1);
      assert.equal(summary.unknownVerdicts, 0);
      assert.equal(summary.bytes, 12);
      assert.equal(summary.avgRtSeconds, 0.04);
      for (const field of ['rtHist', 'p95Ms', 'p99Ms', 'stddevRtMs', 'minRtMs', 'maxRtMs'])
        assert.equal(summary[field], null, field);

      const read = name => readFile(join(cwd, out, 'maxoperf-' + name + '.ldjson'), 'utf8');
      const kpis = await read('kpis'), errors = await read('errors');
      assert.doesNotMatch([result.stdout, result.stderr, stdout, kpis, errors].join('\n'), /fixture-private/);
      const catalog = text => text.trim().split('\n').map(JSON.parse).filter(row => row.label === 'catalog');
      const rows = catalog(kpis).sort((a, b) => a.timestamp - b.timestamp);
      assert.deepEqual(rows.map(r => [r.timestamp, r.count, r.succ, r.fail, r.bytes, r.sum_rt_ms, r.concurrency]), [
        [second, 5, 4, 1, 10, 210, 2],
        [second + 1, 1, 1, 0, 2, 30, 2],
      ]);
      for (const row of rows) {
        assert.equal(row.sample_kind, 'request');
        for (const field of ['rt_hist', 'min_rt_ms', 'max_rt_ms', 'sumsq_rt_ms']) assert.ok(!(field in row), field);
      }
      assert.deepEqual(catalog(errors).map(r => [r.timestamp, r.sample_count]), [[second, 1]]);
    }
  });
