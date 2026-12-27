// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { completeTimingReport, uniformResponseClass } from '../dist/executors/classic/ab-population.js';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

test('a homogeneous response class needs a complete run with positive equal response lengths', async (t) => {
  const summary =
    'This is ApacheBench, Version 2.3 <$Revision: 1923142 $>\nDocument Length: 4 bytes\nComplete requests: 3\nFailed requests: 0\nHTML transferred: 12 bytes\n';
  assert.equal(uniformResponseClass(summary, 3), 'passed');
  assert.equal(uniformResponseClass(summary.replace(/ <\$Revision[^>]*>/, ''), 3), 'passed');
  assert.equal(uniformResponseClass(summary + 'Non-2xx responses: 3\n', 3), 'failed_error_code');
  for (const sample of [
    summary + 'Non-2xx responses: 2\n',
    summary + 'Non-2xx responses: something\n',
    summary + 'Write errors: 1\n',
    summary.replace('4 bytes', '0 bytes').replace('12 bytes', '0 bytes'),
    summary.replace('12 bytes', '11 bytes'),
    summary.replace('Complete requests: 3', 'Complete requests: 2'),
    summary.replace('Failed requests: 0', 'Failed requests: 1'),
    summary + 'HTML transferred: 12 bytes\n',
    summary.replace('1923142', '999'),
    summary.replace(/Version 2\.3[^\n]*/, 'Version 2.4'),
  ])
    assert.equal(uniformResponseClass(sample, 3), undefined);
  const dir = await mkdtemp(join(tmpdir(), 'ab-report-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const path = join(dir, 'samples.tsv'),
    header = 'starttime\tseconds\tctime\tdtime\tttime\twait\n',
    row = 'date\t123\t0\t5\t5\t4\n';
  for (const [text, expected] of [
    [header + row.repeat(3), true],
    [header + row, false],
    [header + row.repeat(4), false],
    [header + row.repeat(2) + row.replace('123', 'invalid'), false],
    ['broken\n' + row.repeat(3), false],
  ]) {
    await writeFile(path, text);
    assert.equal(await completeTimingReport(path, 3), expected);
  }
});

test(
  'native AB CLI pools uniform, mixed-code cohorts without inventing individual status codes',
  { skip: !process.env.MINIPERF_AB_PATH, timeout: 30000 },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), 'ab-uniform-'));
    t.after(() => rm(root, { recursive: true, force: true }));
    const codes = {
      ok: [200, 201, 202, 203],
      bad: [400, 404, 502, 503],
      empty: [200, 200, 200, 200],
      vary: [200, 200, 200, 200],
    };
    const seen = { ok: [], bad: [], empty: [], vary: [] };
    const server = createServer((req, res) => {
      const label = req.url.slice(1),
        status = codes[label][seen[label].length];
      seen[label].push(status);
      const body = label === 'empty' ? '' : label === 'vary' && seen[label].length === 2 ? 'longer' : 'body';
      setTimeout(
        () => {
          res.writeHead(status, { 'Content-Length': body.length });
          res.end(body);
        },
        label === 'bad' ? 110 : 5
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const project = {
      execution: ['ok', 'bad'].map((scenario) => ({
        scenario,
        executor: 'ab',
        concurrency: 2,
        iterations: 2,
      })),
      scenarios: Object.fromEntries(
        ['ok', 'bad'].map((label) => [
          label,
          { requests: [{ label, url: 'http://127.0.0.1:' + server.address().port + '/' + label }] },
        ])
      ),
      settings: { 'artifacts-dir': join(root, 'artifacts') },
      reporting: [{ module: 'passfail', criteria: ['fail>0, continue as failed'] }],
    };
    const path = join(root, 'run.json');
    await writeFile(path, JSON.stringify(project));
    const run = promisify(execFile),
      cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
    await assert.rejects(
      run(process.execPath, [cli, '-n', path], { cwd: root, env: { ...process.env, HOME: root } }),
      (error) => error.code === 3
    );
    assert.deepEqual(seen.ok, codes.ok);
    assert.deepEqual(seen.bad, codes.bad);
    const dir = join(root, 'artifacts');
    const files = (await readdir(dir, { recursive: true })).filter(
      (name) => name.startsWith('maxoperf-kpis.') && name.endsWith('.ldjson')
    );
    assert.ok(files.length);
    const rows = (
      await Promise.all(
        files.map(async (file) =>
          (await readFile(join(dir, file), 'utf8')).trim().split('\n').map(JSON.parse)
        )
      )
    ).flat();
    const passed = summarizeKpiRows(rows, { outcome: 'passed' }),
      failed = summarizeKpiRows(rows, { outcome: 'failed_error_code' });
    assert.equal(passed.count, 4);
    assert.equal(failed.count, 4);
    assert.ok(failed.p95Ms >= 90 && passed.p95Ms < failed.p95Ms);
    assert.equal(summarizeKpiRows(rows).count, 8);
    for (const label of ['empty', 'vary']) {
      const out = join(root, 'artifacts-' + label);
      const uncertain = {
        ...project,
        settings: { 'artifacts-dir': out },
        execution: [{ scenario: label, executor: 'ab', concurrency: 1, iterations: 4 }],
        scenarios: {
          [label]: { requests: [{ label, url: 'http://127.0.0.1:' + server.address().port + '/' + label }] },
        },
      };
      await writeFile(path, JSON.stringify(uncertain));
      await run(process.execPath, [cli, '-n', path], { cwd: root, env: { ...process.env, HOME: root } });
      const file = (await readdir(out)).find(
        (name) => name.startsWith('maxoperf-kpis.') && name.endsWith('.ldjson')
      );
      const unclassified = (await readFile(join(out, file), 'utf8')).trim().split('\n').map(JSON.parse);
      assert.deepEqual(seen[label], codes[label]);
      assert.equal(summarizeKpiRows(unclassified).count, 4);
      assert.equal(summarizeKpiRows(unclassified, { outcome: 'passed' }).p95Ms, null);
    }
  }
);

// feature: executors/ab
test('a single request is a population of one', () => {
  const summary =
    'This is ApacheBench, Version 2.3 <$Revision: 1923142 $>\nDocument Length: 4 bytes\nComplete requests: 1\nFailed requests: 0\nHTML transferred: 4 bytes\n';
  assert.equal(uniformResponseClass(summary, 1), 'passed');
  assert.equal(uniformResponseClass(summary + 'Non-2xx responses: 1\n', 1), 'failed_error_code');
  assert.equal(uniformResponseClass(summary, 0), undefined);
});
