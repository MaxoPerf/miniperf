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

const entry = fileURLToPath(new URL('../dist/cli.js', import.meta.url));
const native = {
  locust: process.env.MINIPERF_LOCUST_PATH,
  gatling: process.env.MINIPERF_GATLING_PROJECT ||
    (process.env.MINIPERF_GATLING_PATH && process.env.MINIPERF_GATLING_MAVEN_REPOSITORY),
};

const selected = process.env.MINIPERF_TEST_HTTP_DRIVERS?.split(',');
for (const [engine, available] of Object.entries(native)) {
  if (selected && !selected.includes(engine)) continue;
  test('native ' + engine + ' adds ramp to hold before and after frozen project exchange', {
    timeout: 240000, skip: !available && 'Requires native ' + engine,
  }, async t => {
    const cwd = await mkdtemp(join(tmpdir(), 'timed-native-' + engine + '-'));
    t.after(() => rm(cwd, { recursive: true, force: true }));
    const hits = [];
    let users = 0;
    const server = createServer((req, res) => {
      // Identify each native user independently of the connection pool.
      const user = req.headers.cookie ?? 'cart=' + (++users);
      if (!req.headers.cookie) res.setHeader('Set-Cookie', user + '; Path=/');
      hits.push({ path: req.url, method: req.method, user, at: performance.now() });
      res.setHeader('Cache-Control', 'no-store');
      setTimeout(() => res.end('ok'), 50);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    t.after(() => { server.close(); server.closeAllConnections(); });

    // A two-second ramp gives Locust two separate batches at two users per second.
    const yaml = `execution:
  - executor: ${engine}
    scenario: cart
    concurrency: 4
    rampUp: 2s
    holdFor: 3s
${engine === 'gatling' ? '    loadSource: yaml\n' : ''}scenarios:
  cart:
    requests:
      - label: Cart
        method: GET
        url: http://127.0.0.1:${server.address().port}/cart
`;
    await writeFile(join(cwd, 'load.yaml'), yaml);
    const cli = async (...args) => (await promisify(execFile)(process.execPath, [entry, ...args], {
      cwd, signal: t.signal, timeout: 100000, env: { ...process.env, TMPDIR: cwd },
    })).stdout;
    const project = async (...args) => JSON.parse(await cli('project', ...args, '--json'));

    async function measure(file, out) {
      hits.length = users = 0;
      await cli('-n', '-q', '-o', 'settings.captureErrorBodies=false',
        '-o', 'settings.artifactsDir=' + out, file);
      const { summary } = JSON.parse(await cli('inspect', out, '--tier=request'));
      assert.equal(summary.outcomes.failed_assertion, 0);
      assert.equal(summary.outcomes.failed_error_code, 0);
      assert.ok(hits.every(hit => hit.path === '/cart' && hit.method === 'GET'));
      const byUser = Map.groupBy(hits, hit => hit.user);
      assert.equal(byUser.size, 4);
      assert.equal(users, 4);
      const starts = [];
      for (const [cookie, requests] of byUser) {
        starts.push(requests[0].at);
        assert.ok(requests.length >= 10 && requests.length <= 115,
          cookie + ' made ' + requests.length + ' requests with 50ms responses');
      }
      const span = hits.at(-1).at - hits[0].at;
      assert.ok(starts.at(-1) - starts[0] >= 600, 'expected staggered user starts');
      assert.ok(span >= 4500 && span < 5700, 'expected five seconds of traffic, saw ' + span + 'ms');
      // Locust can cancel one request per user. Gatling drains the last action.
      const unfinished = hits.length - summary.count;
      assert.ok(unfinished >= 0 && unfinished <= (engine === 'gatling' ? 0 : users),
        'measured ' + summary.count + ' of ' + hits.length + ' arrivals');
      t.diagnostic(out + ': ' + summary.count + '/' + hits.length + ' measured in ' + Math.round(span) + ' ms');
    }

    await measure('load.yaml', 'original');
    hits.length = 0;
    const review = await project('pack', 'load.yaml');
    const pin = ['--revision', review.revision];
    assert.deepEqual(await project('pack', 'load.yaml', '--output', 'bundle.json', ...pin), review);
    await rm(join(cwd, 'load.yaml'));
    const { plan } = await project('inspect', 'bundle.json', '--frozen', ...pin);
    assert.deepEqual(plan.executions.map(e => [e.executor, e.users, e.iterations, e.rampMs, e.durationMs]),
      [[engine, 4, null, 2000, 5000]]);
    assert.deepEqual(await project('unpack', 'bundle.json', '--output', 'copy', ...pin), review);
    assert.equal(await readFile(join(cwd, 'copy/load.yaml'), 'utf8'), yaml);
    assert.deepEqual(hits, []);
    await measure('copy/load.yaml', 'replay');
  });
}
