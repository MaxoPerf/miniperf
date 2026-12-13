import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const cli = resolve('node_modules/@maxoperf/miniperf/dist/cli.js');
const cache = resolve('managed tools');
const env = { ...process.env, K6_NO_USAGE_REPORT: 'true' };
// Exclude preinstalled engines. JMeter still receives the configured Java home and system utilities.
for (const key of Object.keys(env)) {
  if (/^(path|miniperf_(k6|jmeter)_path)$/i.test(key)) delete env[key];
}
env.PATH = process.platform === 'win32' ? join(process.env.SystemRoot, 'System32') : '/usr/bin:/bin';
assert.ok(env.JAVA_HOME, 'Set JAVA_HOME to the supported JMeter prerequisite');

async function run(args, expectedCode = 0) {
  const result = await exec(process.execPath, [cli, ...args], { env, timeout: 240000, maxBuffer: 2 * 1024 * 1024 })
    .then(({ stdout, stderr }) => ({ code: 0, stdout, stderr }), error => {
      if (typeof error.code !== 'number') throw error;
      return error;
    });
  assert.equal(result.code, expectedCode, (result.stdout + result.stderr).slice(-16000));
  return expectedCode === 0 ? result.stdout : result.stdout + result.stderr;
}

const requests = [];
const server = createServer((req, res) => {
  requests.push([req.method, req.url]);
  const failed = req.url === '/unavailable';
  const body = failed ? 'desktop fixture unavailable' : 'desktop fixture ready';
  setTimeout(() => res.writeHead(failed ? 503 : 200, { 'Content-Type': 'text/plain' }).end(body), failed ? 350 : 30);
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');
const origin = 'http://127.0.0.1:' + server.address().port;

async function workload(engine, phase) {
  const offline = phase !== 'cold';
  const artifacts = resolve(engine + '-' + phase);
  const moduleSettings = { 'cache-dir': phase === 'empty' ? resolve('empty-' + engine) : cache, 'downloads-disabled': offline };
  if (process.env.MINIPERF_DESKTOP_MIRROR) moduleSettings.mirror = process.env.MINIPERF_DESKTOP_MIRROR;
  const config = {
    settings: { 'artifacts-dir': artifacts, captureErrorBodies: true },
    modules: { [engine]: moduleSettings },
    execution: [{ executor: engine, scenario: 'desktop', concurrency: 1, iterations: 1 }],
    scenarios: { desktop: { requests: [
      { label: 'ready', url: origin + '/ready' },
      { label: 'unavailable', url: origin + '/unavailable' },
    ] } },
    reporting: [{ module: 'passfail', criteria: [phase === 'warm' ? 'fail>0%' : 'fail>75%'] }],
  };
  const path = resolve('plan.json');
  await writeFile(path, JSON.stringify(config));
  const before = requests.length;
  const output = await run(['-n', path], phase === 'empty' ? 1 : phase === 'warm' ? 3 : 0);
  if (phase === 'empty') {
    assert.match(output, /offline cache/i);
    assert.equal(requests.length, before, 'Cold offline cache sent workload traffic');
    console.log(JSON.stringify({ engine, phase, requests: 0, exit: 1 }));
    return;
  }
  assert.deepEqual(requests.slice(before), [['GET', '/ready'], ['GET', '/unavailable']]);
  const lines = (await readFile(join(artifacts, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  const named = lines.filter(r => r.label !== 'COMBINED' && r.outcome === 'all');
  assert.deepEqual(named.map(r => [r.label, r.executor, r.count, r.succ, r.fail]).sort(), [
    ['ready',engine,1,1,0], ['unavailable',engine,1,0,1],
  ]);
  const ready = named.find(r => r.label === 'ready');
  const failed = named.find(r => r.label === 'unavailable');
  const ms = row => {
    const bins = Object.entries(row.rt_hist);
    assert.equal(bins.length, 1);
    assert.equal(bins[0][1], 1);
    return Number(bins[0][0]);
  };
  const passed = JSON.parse(await run(['inspect', artifacts, '--filter=passed']));
  const all = JSON.parse(await run(['inspect', artifacts, '--show-evidence']));
  assert.equal(passed.summary.count, 1);
  assert.deepEqual(passed.summary.rtHist, ready.rt_hist);
  assert.equal(passed.summary.p95Ms, ms(ready));
  assert.equal(all.summary.count, 2);
  assert.equal(all.summary.p95Ms, Math.max(ms(ready), ms(failed)));
  assert.ok(ms(failed) >= 300, 'The failed sampler must include the fixture delay');
  assert.ok(all.evidence.length > 0, 'Expected a retained HTTP failure');
  for (const item of all.evidence) {
    assert.equal(item.executor, engine);
    assert.equal(item.sample_label, 'unavailable');
    assert.equal(item.response.status, 503);
    assert.equal(item.response.body_text, 'desktop fixture unavailable');
  }
  console.log(JSON.stringify({ engine, phase, passedP95Ms: passed.summary.p95Ms, allP95Ms: all.summary.p95Ms,
    requests: requests.length - before, capturedStatus: 503, exit: phase === 'warm' ? 3 : 0 }));
}

try {
  for (const [engine, version] of [['k6', '0.54.0'], ['jmeter', '5.6.3']]) {
    await workload(engine, 'empty');
    await workload(engine, 'cold');
    const versionDir = join(cache, engine, process.platform + '-' + process.arch, version);
    const entries = await readdir(versionDir);
    assert.equal(entries.length, 1);
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(join(versionDir, entries[0], 'archive'))) hash.update(chunk);
    assert.equal(hash.digest('hex'), entries[0], 'Native archive must match the installed cache digest');
    if (engine === 'k6' && process.env.MINIPERF_DESKTOP_K6_ARCHIVE) {
      await copyFile(join(versionDir, entries[0], 'archive'), process.env.MINIPERF_DESKTOP_K6_ARCHIVE);
    }
    await workload(engine, 'warm');
    console.log(JSON.stringify({ platform: process.platform, arch: process.arch, engine, version, archiveSha256: entries[0] }));
  }
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
