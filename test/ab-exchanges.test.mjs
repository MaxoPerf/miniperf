// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { Readable } from 'node:stream';
import { createServer } from 'node:http';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { readAbExchanges } from '../dist/executors/classic/ab-exchange.js';
import { createReplayReader } from '../dist/executors/replay.js';
import { transactionHistogramBin } from '../dist/hdr.js';

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const run = promisify(execFile);
const instrumented = process.env.MINIPERF_TEST_AB_EXCHANGE_BIN;

test('ApacheBench exchange frames reject gaps, partial, excessive and unexpected capture', async () => {
  const scope = { label: 'test', scenarioId: 's', executor: 'ab', url: 'http://localhost/', capture: false };
  const events = [],
    context = { emit: async (e) => events.push(e), signal: new AbortController().signal };
  const line = 'MPAB1\t1\t1000\t5\t0\t4\t200\t0\t0';
  for (const sample of [
    line,
    line.replace('\t1\t', '\t2\t') + '\n',
    line + '\tunexpected\n',
    'X'.repeat(120000),
  ]) {
    await assert.rejects(readAbExchanges(Readable.from([Buffer.from(sample)]), scope, context), /Invalid/);
  }
  assert.equal(events.length, 0);
  await readAbExchanges(
    Readable.from([Buffer.from(line.replace('200\t0', '200\t1') + '\n')]),
    scope,
    context,
  );
  assert.equal(events[0].kind, 'replay-unclassified');
  assert.equal(events[0].failureObserved, true);
});

// feature: executors/ab
test(
  'native AB exchange-v1 preserves mixed per-request cohorts, evidence and connection reuse',
  {
    skip: !instrumented || !process.env.MINIPERF_AB_PATH,
    timeout: 90000,
  },
  async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'ab-exchange-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    let traffic = [],
      active = 0,
      peak = 0;
    const server = createServer((req, res) => {
      const index = traffic.length,
        failed = index % 2 === 1,
        code = failed ? 503 : 200;
      active++;
      peak = Math.max(peak, active);
      const tag = String(index).padStart(2, '0'),
        content = ('exchange-' + tag + '-end').padEnd(index === 1 ? 70000 : 15, '.');
      traffic.push({
        tag,
        code,
        port: req.socket.remotePort,
        header: req.headers['x-case'],
        method: req.method,
        path: req.url,
      });
      res.writeHead(code, {
        'Content-Length': content.length,
        'Content-Type': 'text/plain',
        'X-Response': tag,
        'Set-Cookie': 'should-hide',
        Connection: req.headers.connection?.toLowerCase() === 'keep-alive' ? 'keep-alive' : 'close',
      });
      res.flushHeaders();
      setTimeout(
        () => {
          res.write(content.slice(0, 6));
          setTimeout(() => {
            res.end(content.slice(6));
            active--;
          }, 8);
        },
        failed ? 320 : 55,
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => {
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    });
    const url = 'http://127.0.0.1:' + server.address().port + '/work';
    async function invoke(name, capture, keepalive, opts = {}) {
      const out = join(dir, name),
        path = join(dir, name + '.json'),
        target = opts.url ?? url;
      const project = {
        modules: { ab: { path: opts.binary ?? instrumented, 'result-format': 'exchange-v1' } },
        settings: { 'artifacts-dir': out, captureErrorBodies: capture, 'check-interval': '25ms' },
        execution: [
          {
            executor: 'ab',
            scenario: 'traffic',
            'scenario-id': 'ab-fixture',
            concurrency: opts.c ?? 3,
            iterations: 3,
          },
        ],
        scenarios: {
          traffic: {
            keepalive,
            requests: [
              {
                url: target,
                label: 'work',
                headers: { 'X-Case': 'observed', Authorization: 'Bearer ab-secret' },
              },
            ],
          },
        },
        reporting: [{ module: 'passfail', criteria: ['fail>0, continue as failed'] }],
      };
      await writeFile(path, JSON.stringify(project));
      let exit = 0,
        stderr = '';
      try {
        await run(process.execPath, [cli, '--no-system-configs', '-n', path], { cwd: dir });
      } catch (e) {
        exit = e.code;
        stderr = e.stderr + e.stdout;
      }
      return { out, exit, stderr };
    }
    for (const [name, opts] of [
      ['stock', { binary: process.env.MINIPERF_AB_PATH }],
      ['too-many', { c: 65 }],
      ['https', { url: url.replace('http:', 'https:') }],
    ]) {
      const failure = await invoke(name, false, false, opts);
      assert.notEqual(failure.exit, 0);
      assert.match(failure.stderr, /requires .*ApacheBench|requires fixed-count/i);
      assert.equal(traffic.length, 0);
    }
    const receipts = [];
    for (const [capture, keepalive] of [
      [true, false],
      [true, true],
      [false, true],
    ]) {
      traffic = [];
      peak = 0;
      const { out, exit, stderr } = await invoke('run-' + capture + keepalive, capture, keepalive);
      assert.equal(exit, 3, stderr);
      const files = await readdir(out, { recursive: true });
      const native = (
        await readFile(
          join(
            out,
            files.find((f) => f.endsWith('samples.tsv')),
          ),
          'utf8',
        )
      )
        .trim()
        .split('\n')
        .slice(1)
        .map((line) => Number(line.split('\t')[4]));
      const inspect = async (filter) =>
        JSON.parse(
          (await run(process.execPath, [cli, 'inspect', out, '--filter=' + filter, '--show-evidence']))
            .stdout,
        );
      const all = await inspect('all'),
        pass = await inspect('passed'),
        fail = await inspect('failed_error_code');
      assert.equal(traffic.length, 9);
      assert.equal(peak, 3);
      const connections = new Set(traffic.map((r) => r.port)).size;
      assert.equal(connections, keepalive ? 3 : 9);
      assert.ok(traffic.every((r) => r.header === 'observed' && r.method === 'GET' && r.path === '/work'));
      assert.equal(all.summary.count, 9);
      assert.equal(pass.summary.count, 5);
      assert.equal(fail.summary.count, 4);
      assert.ok(
        Math.max(...Object.keys(pass.summary.rtHist).map(Number)) <
          Math.min(...Object.keys(fail.summary.rtHist).map(Number)),
      );
      assert.ok(fail.summary.p95Ms >= 200);
      const raw = [],
        reader = createReplayReader({
          'data-file': join(
            out,
            files.find((f) => f.endsWith('samples.tsv')),
          ),
          scenarioId: 'raw',
        });
      await reader.poll({ signal: new AbortController().signal, emit: async (e) => raw.push(e) }, true);
      assert.deepEqual(
        raw.map((e) => e.elapsedMs),
        native,
      );
      assert.ok(raw.every((e) => e.kind === 'replay-unclassified' && e.responseCode === undefined));
      const bins = {};
      for (const duration of native) {
        const bin = transactionHistogramBin(duration);
        bins[bin] = (bins[bin] ?? 0) + 1;
      }
      assert.deepEqual(all.summary.rtHist, bins);
      assert.deepEqual(pass.evidence, []);
      const rows = fail.evidence;
      if (capture) {
        assert.deepEqual(
          new Set(rows.map((r) => r.response.headers['x-response'])),
          new Set(traffic.filter((r) => r.code === 503).map((r) => r.tag)),
        );
        for (const row of rows) {
          assert.equal(row.capture_source, 'ab-exchange-v1');
          assert.equal(row.scenario_id, 'ab-fixture');
          const tag = row.response.headers['x-response'];
          const expected = ('exchange-' + tag + '-end').padEnd(tag === '01' ? 70000 : 15, '.');
          assert.equal(row.response.body_bytes, expected.length);
          assert.equal(row.response.body_truncated, expected.length > 65536);
          assert.equal(row.response.body_text, expected.slice(0, 65536));
          assert.equal(row.response.status, 503);
          assert.equal(row.request.body_availability, 'known_empty');
          assert.equal(row.request.headers.authorization, '[REDACTED]');
          assert.equal(row.response.headers['set-cookie'], '[REDACTED]');
          assert.ok(fail.summary.rtHist[transactionHistogramBin(row.duration_ms)] > 0);
        }
      } else assert.deepEqual(rows, []);
      for (const file of files.filter((f) => f.endsWith('stdout.log') || f.endsWith('stderr.log')))
        assert.doesNotMatch(
          await readFile(join(out, file), 'utf8'),
          /ab-secret|should-hide|exchange-\d\d-end/,
        );
      receipts.push({
        capture,
        keepalive,
        exit,
        peak,
        connections,
        nativeMs: native,
        passed: pass.summary.rtHist,
        failed: fail.summary.rtHist,
        failedEvidence: Object.fromEntries(
          rows.map((r) => [
            r.response.headers['x-response'],
            {
              received: r.response.body_bytes,
              saved: r.response.body_text.length,
              truncated: r.response.body_truncated,
            },
          ]),
        ),
      });
    }
    if (process.env.MINIPERF_AB_TEST_RECEIPT)
      await writeFile(process.env.MINIPERF_AB_TEST_RECEIPT, JSON.stringify(receipts, null, 2) + '\n');
  },
);
