// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createReplayReader } from '../dist/executors/replay.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const exec = promisify(execFile);

// The k6 reader baseline has four HTTP samples across a 43-second span.
// Reproduce its relevant measurements offline, without contacting the recorded URLs.
// MINIPERF_K6_COMPAT_CSV may point at tests/resources/k6/k6_kpi.csv from
// the upstream compatibility fixture at commit 88390a128a244bb1aa901dd0ce0823a08f0ce010.
const times = [1633706790, 1633706792, 1633706832, 1633706833];
const durations = [245.591442, 238.032448, 0, 0];

function recording() {
  const rows = ['metric_name,timestamp,metric_value,error,error_code,expected_response,name,scenario,status'];
  for (const [i, second] of times.entries()) {
    const tags = i < 2 ? ',,true,home,default,200' : 'lookup: no such host,1101,false,lookup,default,0';
    rows.push(
      `http_reqs,${second},1.000000,${tags}`,
      `http_req_duration,${second},${durations[i].toFixed(6)},${tags}`,
      `http_req_failed,${second},${i < 2 ? 0 : 1},${tags}`,
    );
  }
  return rows.join('\n');
}

function checkResults(summary) {
  assert.equal(summary.count, 4);
  assert.deepEqual(summary.outcomes, { passed: 2, failed_error_code: 2, failed_assertion: 0 });
  assert.equal(summary.knownFailures, 2);
  assert.deepEqual(summary.responseCodes, { '200': 2, '0': 2 });
}

test('k6 CSV replay counts two DNS failures with zero duration and two successes exactly once', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'compat-k6-csv-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const file = join(cwd, 'requests.csv');
  await writeFile(file, process.env.MINIPERF_K6_COMPAT_CSV
    ? await readFile(process.env.MINIPERF_K6_COMPAT_CSV) : recording());
  const reader = createReplayReader({ scenarioId: 'shop', scenario: {}, 'data-file': file });
  const samples = [];
  const ctx = { signal: t.signal, emit: async sample => { samples.push(sample); } };
  await reader.poll(ctx);
  await reader.poll(ctx, true);
  assert.equal(reader.format, 'k6-csv');
  assert.deepEqual(samples.map(s => s.timestampMs), times.map(t => t * 1000));
  assert.deepEqual(samples.map(s => s.elapsedMs), durations);
  assert.deepEqual(samples.map(s => s.error?.message), [undefined, undefined, 'lookup: no such host', 'lookup: no such host']);
  await writeFile(join(cwd, 'replay.json'), JSON.stringify({
    settings: { artifactsDir: 'out' },
    execution: [{ executor: 'external-results-loader', scenario: 'shop' }],
    scenarios: { shop: { dataFile: file, dataFormat: 'k6-csv' } },
  }));
  await exec(process.execPath, [cli, '-n', 'replay.json'], { cwd, signal: t.signal, timeout: 15000 });
  const rows = (await readFile(join(cwd, 'out', 'maxoperf-kpis.ldjson'), 'utf8'))
    .trim().split('\n').map(JSON.parse).filter(row => row.label === 'COMBINED' && row.outcome === 'all');
  assert.deepEqual(rows.map(row => [row.timestamp, row.count, row.succ, row.fail]), [
    [1633706790, 1, 1, 0], [1633706792, 1, 1, 0], [1633706832, 1, 0, 1], [1633706833, 1, 0, 1],
  ]);
  const saved = await exec(process.execPath, [cli, 'inspect', 'out'], { cwd, signal: t.signal, timeout: 15000 });
  checkResults(JSON.parse(saved.stdout).summary);
});

const binary = process.env.MINIPERF_NATIVE_K6_BINARY;
test('a late k6 exit 17 fails the saved run even when four real observations were drained', {
  timeout: 30000, skip: (!binary || process.platform === 'win32') && 'Requires native k6 and a POSIX shell',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'compat-k6-exit-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    if (req.url === '/reset') req.socket.destroy();
    // A GET on a reused connection can transparently retry a reset in Go.
    else res.writeHead(200, { Connection: 'close' }).end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  await writeFile(join(cwd, 'test.js'), `import http from 'k6/http';
export default function () {
  http.get('${origin}/ok');
  http.get('${origin}/reset');
}`);
  // Preserve the actual binary's output and probe. Only change a successful run's exit.
  const wrapper = join(cwd, 'late-exit');
  await writeFile(wrapper, '#!/bin/sh\n"$NATIVE_BINARY" "$@" || exit $?\nif [ "$1" = run ]; then exit 17; fi\n', { mode: 0o700 });
  await writeFile(join(cwd, 'test.json'), JSON.stringify({
    settings: { artifactsDir: 'out', captureErrorBodies: false },
    modules: { k6: { path: wrapper, downloadsDisabled: true } },
    execution: [{ executor: 'k6', scenario: 'shop', iterations: 2, concurrency: 1 }],
    scenarios: { shop: { script: 'test.js' } },
  }));
  const run = (...args) => exec(process.execPath, [cli, ...args], {
    cwd, signal: t.signal, env: { HOME: cwd, TMPDIR: cwd, PATH: process.env.PATH, NATIVE_BINARY: binary },
  });
  await assert.rejects(run('-n', 'test.json'), err => {
    assert.equal(err.code, 1, err.stderr);
    assert.match(err.stdout + err.stderr, /k6 exited 17/);
    return true;
  });
  assert.deepEqual(hits, ['/ok', '/reset', '/ok', '/reset']);
  const saved = JSON.parse((await run('inspect', 'out')).stdout);
  checkResults(saved.summary);
  assert.equal(saved.run_verdict.exit_code, 1);
});
