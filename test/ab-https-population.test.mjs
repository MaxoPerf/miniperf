// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createServer } from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { classicExecutors } from '../dist/executors/classic.js';

const exec = promisify(execFile);
const header = 'This is ApacheBench, Version 2.3 <$Revision: 1923142 $>\n';

async function setup(t) {
  const dir = await mkdtemp(join(process.env.MINIPERF_QUAL_TMP ?? tmpdir(), 'ab-https-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const events = [];
  const ctx = { signal: t.signal, emit: async (e) => events.push(e), reportFailure: () => {} };
  // A stand-in for ab: it writes the timing report that -g names and prints the given summary.
  const fake = async (summary, rows) => {
    const path = join(dir, 'fake-ab.mjs');
    await writeFile(path, `#!/usr/bin/env node
import {writeFileSync} from 'node:fs';
const args = process.argv.slice(2);
const rows = ${rows};
writeFileSync(args[args.indexOf('-g') + 1], 'starttime\\tseconds\\tctime\\tdtime\\tttime\\twait\\n' +
  Array.from({length: rows}, () => 'Mon Jan 1 00:00:00 2029\\t1797258305\\t0\\t5\\t5\\t4\\n').join(''));
process.stdout.write(${JSON.stringify(summary)});
`, { mode: 0o700 });
    return path;
  };
  const run = async (load, url, path) => {
    const task = classicExecutors.ab.create({ scenarioId: 's', artifactsDir: dir, ...load, moduleSettings: { path },
      scenario: { requests: [url] } }, ctx);
    await task.prepare(ctx);
    await task.startup(ctx);
    try { while (!await task.check(ctx)) await new Promise((r) => setTimeout(r, 10)); } finally { await task.shutdown(); }
    return events.filter((e) => e.kind === 'observation').map((e) => e.outcome);
  };
  return { dir, fake, run, events };
}

const body = (n, bytes = 4) => `Document Length: ${bytes} bytes\nComplete requests: ${n}\nFailed requests: 0\nHTML transferred: ${bytes * n} bytes\n`;

// feature: executors/ab
test('a fixed HTTPS count is a verified population', { skip: process.platform === 'win32' }, async (t) => {
  const { fake, run } = await setup(t);
  assert.deepEqual(await run({ iterations: 3 }, 'https://127.0.0.1:1/', await fake(header + body(3), 3)), ['passed', 'passed', 'passed']);
});

// feature: executors/ab
test('a run where every response was non-2xx is failed, however long it ran', { skip: process.platform === 'win32' }, async (t) => {
  const { fake, run } = await setup(t);
  const summary = header + body(5, 4).replace('Failed requests: 0', 'Failed requests: 0') + 'Non-2xx responses: 5\n';
  assert.deepEqual(await run({ 'hold-for': '1s' }, 'http://127.0.0.1:1/', await fake(summary, 5)), Array(5).fill('failed_error_code'));
});

// feature: executors/ab
test('a run with some 2xx responses is not called failed', { skip: process.platform === 'win32' }, async (t) => {
  const { fake, run, events } = await setup(t);
  const summary = header + body(5, 4) + 'Non-2xx responses: 4\n';
  await run({ 'hold-for': '1s' }, 'http://127.0.0.1:1/', await fake(summary, 5));
  const rows = events.filter((e) => e.sampleKind);
  assert.equal(rows.length, 5);
  assert.ok(rows.every((e) => e.outcome !== 'failed_error_code'));
});

// feature: executors/ab
test('actual ApacheBench over HTTPS is a fixed population', { skip: !process.env.MINIPERF_AB_PATH || process.platform === 'win32', timeout: 60000 }, async (t) => {
  const { dir, run } = await setup(t);
  const key = join(dir, 'key.pem'), cert = join(dir, 'cert.pem');
  await exec('openssl', ['req', '-x509', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes', '-days', '1',
    '-subj', '/CN=127.0.0.1', '-keyout', key, '-out', cert], { timeout: 10000 });
  const server = createServer({ key: await readFile(key), cert: await readFile(cert) }, (_, res) => {
    res.writeHead(200, { 'Content-Length': 4 });
    res.end('okay');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => new Promise((r) => { server.closeAllConnections(); server.close(r); }));
  const outcomes = await run({ iterations: 3 }, `https://127.0.0.1:${server.address().port}/`, process.env.MINIPERF_AB_PATH);
  assert.deepEqual(outcomes, ['passed', 'passed', 'passed']);
});
