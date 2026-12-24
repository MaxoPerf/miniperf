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

// Owner decision 2026-12-15: a scenario assertion that expects 404 but receives 200 is a recorded
// failure, and the Locust run exits zero like the reference (which never passed --exit-code-on-error).
// Connection and HTTP error failures still exit non-zero.
async function run(t, requests, scenarioExtra = {}, planExtra = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'miniperf-locust-404-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const hits = [];
  const server = createServer((request, response) => { hits.push(request.url); request.url === '/bad' ? response.writeHead(500).end() : response.end('ok'); });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const artifacts = join(directory, 'results');
  await writeFile(join(directory, 'plan.json'), JSON.stringify({
    settings: { 'artifacts-dir': artifacts },
    execution: [{ executor: 'locust', scenario: 's', iterations: 2, concurrency: 1 }],
    scenarios: { s: { requests: requests(base), ...scenarioExtra } }, ...planExtra,
  }));
  let code = 0;
  try { await execute(process.execPath, [cli, '-n', 'plan.json'], { cwd: directory, env: { ...process.env, HOME: directory }, timeout: 100000 }); } catch (error) { code = error.code; }
  const file = (await readdir(artifacts)).find(name => name.startsWith('maxoperf-kpis.'));
  const rows = (await readFile(join(artifacts, file), 'utf8')).trim().split('\n').map(JSON.parse);
  const folder = (await readdir(artifacts)).find(name => name.startsWith('locust-'));
  const samples = (await readFile(join(artifacts, folder, 'samples.jsonl'), 'utf8')).trim().split('\n').map(JSON.parse).filter(row => row.kind === 'request');
  const outcomes = { passed: 0, failed_error_code: 0, failed_assertion: 0 };
  for (const row of samples) outcomes[row.outcome]++;
  return { code, hits, rows: rows.length, summary: { outcomes } };
}

const skip = !process.env.MINIPERF_LOCUST_PATH && 'MINIPERF_LOCUST_PATH not set';

test('expected 404 but received 200 is counted as failed assertions and exits zero', { skip, timeout: 120000 }, async t => {
  const result = await run(t, base => [{ url: base + '/ok', assert: [{ contains: ['404'], subject: 'http-code' }] }]);
  assert.equal(result.code, 0);
  assert.equal(result.hits.length, 2);
  assert.deepEqual(result.summary.outcomes, { passed: 0, failed_error_code: 0, failed_assertion: 2 });
});

test('a real HTTP error status still fails the run', { skip, timeout: 120000 }, async t => {
  const result = await run(t, base => [{ url: base + '/bad' }]);
  assert.equal(result.code, 1);
  assert.equal(result.summary.outcomes.passed, 0);
});

test('a default failure criterion fails the run on assertions alone', { skip, timeout: 120000 }, async t => {
  for (const criterion of ['fail>0', 'fail>0%']) {
    const requests = base => [{ url: base + '/ok', assert: ['absent'] }];
    const result = await run(t, requests, {}, { reporting: [{ module: 'passfail', criteria: [criterion] }] });
    assert.equal(result.code, 3, criterion);
    assert.deepEqual(result.summary.outcomes, { passed: 0, failed_error_code: 0, failed_assertion: 2 });
  }
});
