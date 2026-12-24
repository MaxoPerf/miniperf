// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { summarizeKpiRows } from '../dist/kpi-rows.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const execute = promisify(execFile);

// The endpoint records received work independently of either engine's native report.
test('one CLI run combines native k6 and JMeter verdicts, weighted tails and HTTP evidence', {
  skip: !process.env.MINIPERF_K6_PATH || !process.env.MINIPERF_JMETER_PATH,
  timeout: 60000,
}, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-mixed-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const counts = { fast: 0, slow: 0 };
  const server = createServer((request, response) => {
    if (request.url === '/fast') {
      counts.fast++;
      response.end('ok');
    } else if (request.url === '/slow') {
      counts.slow++;
      setTimeout(() => {
        response.writeHead(503, { 'content-type': 'text/plain' });
        response.end('fixture unavailable');
      }, 800);
    } else { response.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => {server.close(resolve); server.closeAllConnections();}));
  const url = 'http://127.0.0.1:' + server.address().port;
  const artifacts = join(directory, 'results');
  await writeFile(join(directory, 'mixed.json'), JSON.stringify({
    settings: { 'artifacts-dir': artifacts, captureErrorBodies: true },
    execution: [
      { executor: 'k6', scenario: 'search', iterations: 19, concurrency: 1 },
      { executor: 'jmeter', scenario: 'checkout', iterations: 1, concurrency: 1 },
    ],
    scenarios: {
      search: { requests: [{ url: url + '/fast', label: 'GET search' }] },
      checkout: { requests: [{ url: url + '/slow', label: 'GET checkout' }] },
    },
    reporting: [{ module: 'passfail', criteria: ['fail>0, continue as failed'] }],
  }));
  await assert.rejects(execute(process.execPath, [cli, '-n', 'mixed.json'], {
    cwd: directory, env: { ...process.env, HOME: directory },
  }), error => {assert.equal(error.code, 3, error.stdout + error.stderr);return true;});
  assert.deepEqual(counts, { fast: 19, slow: 1 });

  const files = await readdir(artifacts);
  const read = async prefix => readFile(join(artifacts, files.find(name => name.startsWith(prefix))), 'utf8');
  const kpis = (await read('maxoperf-kpis.')).trim().split('\n').map(JSON.parse);
  const errors = (await read('maxoperf-errors.')).trim().split('\n').map(JSON.parse);
  const bodies = JSON.parse(await read('maxoperf-error-bodies.'));
  const all = summarizeKpiRows(kpis);
  const passed = summarizeKpiRows(kpis, { outcome: 'passed' });
  assert.equal(all.count, 20);
  assert.equal(passed.count, 19);
  assert.deepEqual(all.outcomes, { passed: 19, failed_error_code: 1, failed_assertion: 0 });
  assert.equal(summarizeKpiRows(kpis, { executor: 'jmeter', scenarioRef: 'checkout' }).count, 1);
  assert.equal(summarizeKpiRows(kpis, { executor: 'k6', scenarioRef: 'search' }).count, 19);
  // The 19th order statistic is the highest passing histogram bucket.
  assert.equal(all.p95Ms, passed.p99Ms);
  assert.ok(all.p99Ms >= 750, String(all.p99Ms));
  assert.ok(all.p99Ms > passed.p99Ms);
  assert.ok(errors.some(row => row.executor === 'jmeter' && row.responseCode === '503' && row.sample_count === 1));
  assert.ok(bodies.some(row => row.scenario_ref === 'checkout' && row.response.body_text === 'fixture unavailable'));
});
