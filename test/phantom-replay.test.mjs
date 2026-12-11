import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { replayExecutors } from '../dist/executors/replay.js';

const run = promisify(execFile),
  cli = resolve('dist/cli.js');
const root = process.env.MINIPERF_TEST_PHANTOM_ROOT,
  template = process.env.MINIPERF_TEST_PHANTOM_TEMPLATE;
async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'miniperf-phantom-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const req = Buffer.from('GET /fail HTTP/1.1\r\nHost: localhost\r\n\r\n');
const res = Buffer.from('HTTP/1.1 503 Busy\r\nContent-Type: text/plain\r\nContent-Length: 3\r\n\r\nno\n');
const failed = `1000.010\tbad\t1721\t31\t80\t1500\t110\t1251\t${req.length}\t${res.length}\t0\t503`;
const full = Buffer.concat([
  Buffer.from(`${req.length} ${res.length} 1721 1251 0\n`),
  req,
  Buffer.from('\n'),
  res,
  Buffer.from('\n'),
]);
const ctx = (events) => ({ signal: new AbortController().signal, emit: async (e) => events.push(e) });
const moduleFor = (dir, opts = {}) =>
  replayExecutors['external-results-loader'].create({
    projectDir: dir,
    scenarioId: 'suite',
    scenario: {},
    'data-file': 'phout',
    'data-format': 'phantom-phout',
    captureErrorBodies: true,
    ...opts,
  });

test('explicit phout maps native HTTP and network verdicts, real zero phases, and missing evidence', async (t) => {
  const dir = await fixture(t),
    events = [];
  await writeFile(
    join(dir, 'phout'),
    [
      '1000.001\t\t2200\t0\t100\t1800\t300\t700\t30\t50\t0\t302',
      failed,
      '1000.013\tno route\t543\t500\t0\t0\t0\t440\t0\t0\t111\t0',
    ].join('\n'),
  );
  await (await moduleFor(dir)).check(ctx(events));
  assert.deepEqual(
    events.map((e) => [e.label, e.outcome, e.responseCode]),
    [
      ['N/A', 'passed', '302'],
      ['bad', 'failed_error_code', '503'],
      ['no route', 'failed_error_code', 'ERRNO_111'],
    ],
  );
  assert.deepEqual(
    events.map((e) => [e.timestamp, e.elapsedMs, e.connectMs, e.latencyMs, e.bytes]),
    [
      [1000001, 2.2, 0, 1.8, 50],
      [1000010, 1.721, 0.031, 1.5, res.length],
      [1000013, 0.543, 0.5, 0, 0],
    ],
  );
  assert.ok(events.every((e) => e.evidenceAvailability === 'unavailable'));
  const defaultModule = await moduleFor(dir, { 'data-format': undefined });
  await assert.rejects(defaultModule.check(ctx([])), /requires explicit data-format/);
});

test('failed traces require an unambiguous exact native match before publishing any rows', async (t) => {
  const dir = await fixture(t);
  for (const [phout, log, reason] of [
    [failed + '\n' + failed.replace('bad', 'another label'), full, /uniquely/],
    [failed, Buffer.concat([full, full]), /uniquely/],
    [failed, full.subarray(0, -1), /Truncated/],
    [failed, Buffer.alloc(0), /no uniquely/],
    [failed.replace('\t1251\t', '\t1252\t'), full, /uniquely/],
    [failed + '\textra', full, /12 native/],
    [failed.replace('\t0\t503', '\t0\t0'), full, /no final HTTP status/],
  ]) {
    await writeFile(join(dir, 'phout'), phout);
    await writeFile(join(dir, 'full.log'), log);
    const events = [],
      module = await moduleFor(dir, { 'phantom-full-log': 'full.log' });
    await assert.rejects(module.check(ctx(events)), reason);
    await assert.rejects(module.check(ctx(events)), reason);
    assert.deepEqual(events, []);
  }
  await writeFile(join(dir, 'phout'), failed);
  const events = [];
  await (await moduleFor(dir, { 'phantom-full-log': 'missing', captureErrorBodies: false })).check(ctx(events));
  assert.equal(events.length, 1);
  assert.equal(events[0].evidenceAvailability, 'unavailable');
});

test(
  'genuine Linux Phantom HTTP workload feeds CLI phout replay, failure inspection and criteria',
  { skip: !(root && template), timeout: 180_000 },
  async (t) => {
    const dir = await fixture(t),
      hits = [];
    const requestBody = 'order-π',
      responseBody = 'busy-π';
    const server = createServer(async (req, res) => {
      const parts = [];
      for await (const part of req) parts.push(part);
      hits.push([req.method, req.url, Buffer.concat(parts).toString()]);
      const fail = req.url === '/fail';
      if (fail) await new Promise((resolve) => setTimeout(resolve, 45));
      const body = fail ? responseBody : 'ready';
      res.writeHead(fail ? 503 : 200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Content-Length': Buffer.byteLength(body),
        Connection: 'close',
      });
      res.end(body);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const port = server.address().port;
    const rows = [];
    for (const [method, path, label, body] of [
      ['GET', '/ok', 'available', ''],
      ['POST', '/fail', 'unavailable', requestBody],
    ]) {
      const raw = Buffer.from(
        `${method} ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nAuthorization: Bearer synthetic-native-token\r\nContent-Type: text/plain\r\nContent-Length: ${Buffer.byteLength(body)}\r\nConnection: close\r\n\r\n${body}`,
      );
      rows.push(Buffer.from(`${raw.length} 0 ${label}\n`), raw, Buffer.from('\n'));
    }
    await writeFile(join(dir, 'schedule'), Buffer.concat(rows));
    const source = await readFile(template);
    assert.equal(
      createHash('sha256').update(source).digest('hex'),
      'ce6fc7191509f4c8c20c8201ce775795a89fa462d5bdc7930173857b8f1c6f85',
    );
    const substitutions = {
      modules_path: join(root, 'usr/lib/phantom'),
      additional_modules: '',
      threads: 1,
      log: 'engine.log',
      kpi_file: 'phout',
      full_log: 'full.log',
      full_log_level: 'proto_warning',
      source: 'source_t source_log = source_log_t { filename = "schedule" }',
      ssl: '',
      address: '127.0.0.1',
      port,
      timeout: 3000,
      instances: 1,
      stat_log: 'stat.log',
    };
    const conf = source.toString().replace(/\$(\w+)/g, (_, key) => {
      assert.ok(Object.hasOwn(substitutions, key));
      return substitutions[key];
    });
    await writeFile(join(dir, 'phantom.conf'), conf);
    const phantom = join(root, 'usr/bin/phantom'),
      nativeEnv = {
        ...process.env,
        OPENSSL_CONF: '/dev/null',
        LD_LIBRARY_PATH: join(root, 'usr/lib/x86_64-linux-gnu'),
      };
    assert.equal(
      createHash('sha256')
        .update(await readFile(phantom))
        .digest('hex'),
      'e03b51b0d07ff4e4aac85c0555a14dda868bf71b0c305953d0c36fad14c52bbd',
    );
    for (const step of ['check', 'run'])
      await run(phantom, [step, 'phantom.conf'], { cwd: dir, env: nativeEnv, timeout: 30_000 });
    assert.deepEqual(hits, [
      ['GET', '/ok', ''],
      ['POST', '/fail', requestBody],
    ]);
    const phout = (await readFile(join(dir, 'phout'), 'utf8'))
      .trimEnd()
      .split('\n')
      .map((l) => l.split('\t'));
    assert.equal(phout.length, 2);
    assert.ok(Number(phout[1][2]) >= 45_000);
    assert.ok(Number(phout[1][5]) >= 45_000);
    const artifacts = join(dir, 'artifacts');
    const launch = async (name, capture, criteria = []) => {
      const out = join(artifacts, name);
      const config = {
        settings: { 'artifacts-dir': out, captureErrorBodies: capture },
        execution: [{ executor: 'external-results-loader', scenario: 'legacy' }],
        scenarios: { legacy: { 'data-file': 'phout', 'data-format': 'phantom-phout', 'phantom-full-log': 'full.log' } },
        reporting: [{ module: 'passfail', criteria }],
      };
      const yaml = join(dir, name + '.json');
      await writeFile(yaml, JSON.stringify(config));
      const proc = await run(process.execPath, [cli, '-n', yaml], {
        cwd: dir,
        env: { ...process.env, HOME: dir },
        timeout: 45_000,
      }).then(
        (x) => ({ ...x, code: 0 }),
        (e) => e,
      );
      assert.equal(proc.code, criteria.length ? 3 : 0, proc.stdout + proc.stderr);
      return out;
    };
    const out = await launch('capture', true);
    const inspect = async (dir, filter) =>
      JSON.parse(
        (
          await run(process.execPath, [cli, 'inspect', dir, '--filter=' + filter, '--show-evidence'], {
            cwd: dir,
            timeout: 30_000,
          })
        ).stdout,
      );
    const passed = await inspect(out, 'passed'),
      failure = await inspect(out, 'failed_error_code');
    assert.equal(passed.summary.count, 1);
    assert.equal(failure.summary.count, 1);
    for (const [field, index] of [
      ['avgRtSeconds', 2],
      ['avgConnectSeconds', 3],
      ['avgLatencySeconds', 5],
    ]) {
      assert.equal(typeof failure.summary[field], 'number');
      assert.ok(Math.abs(failure.summary[field] - Number(phout[1][index]) / 1e6) < 1e-12);
    }
    assert.equal(failure.summary.bytes, Number(phout[1][9]));
    const evidenceFile = (await readdir(out)).find(
      (name) => name.startsWith('maxoperf-error-bodies.') && name.endsWith('.json'),
    );
    const items = JSON.parse(await readFile(join(out, evidenceFile), 'utf8'));
    assert.ok(items.length > 0);
    assert.ok(
      items.every(
        (item) =>
          item.response.status === 503 &&
          item.sample_label === 'unavailable' &&
          item.request.method === 'POST' &&
          item.request.url === '/fail' &&
          item.request.body_text === requestBody &&
          item.response.body_text === responseBody &&
          item.capture_source === 'phantom-full-log',
      ),
    );
    assert.ok(!JSON.stringify(items).includes('synthetic-native-token'));
    const off = await launch('no-evidence', false, ['fail>0%, continue as failed']);
    assert.ok(!(await readdir(off)).some((name) => name.startsWith('maxoperf-error-bodies.')));
    t.diagnostic(
      'phantom-receipt ' +
        JSON.stringify({
          hits,
          phout: phout.map((f) => f.join('\t')),
          native_exits: [0, 0],
          replay_exit: 0,
          criteria_exit: 3,
          passed: passed.summary.count,
          failed: failure.summary.count,
          failed_timing_ms: Number(phout[1][2]) / 1000,
          failed_connect_ms: Number(phout[1][3]) / 1000,
          failed_latency_ms: Number(phout[1][5]) / 1000,
          failed_exchange: {
            label: items[0].sample_label,
            method: items[0].request.method,
            target: items[0].request.url,
            status: items[0].response.status,
            request_body: items[0].request.body_text,
            response_body: items[0].response.body_text,
          },
          disabled_capture_items: 0,
        }),
    );
  },
);
