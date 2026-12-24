// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const binary = process.env.MINIPERF_NATIVE_K6_BINARY ?? process.env.MINIPERF_K6_PATH;
const path = [binary && dirname(binary), process.env.PATH].filter(Boolean).join(delimiter);
const available = path.split(delimiter).some(dir => existsSync(join(dir, 'k6')));

test('timed native k6 preserves the inclusive ramp and all four users through frozen CLI exchange', {
  timeout: 60000, skip: !available && !binary && 'Requires native k6',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'timed-native-k6-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const hits = [];
  const server = createServer((req, res) => {
    hits.push({ path: req.url, at: performance.now() });
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const script = `import http from 'k6/http';
import { sleep } from 'k6';
export default function () {
  http.get('http://127.0.0.1:${server.address().port}/cart/' + __VU);
  sleep(0.1);
}
`;
  const yaml = `execution:
  - executor: k6
    scenario: cart
    concurrency: 4
    loadSource: yaml
    rampUp: 1s
    holdFor: 4s
scenarios:
  cart: {script: cart.js}
`;
  await writeFile(join(cwd, 'load.yaml'), yaml);
  await writeFile(join(cwd, 'cart.js'), script);
  const cli = async (...args) => (await promisify(execFile)(process.execPath,
    [resolve('dist/cli.js'), ...args], { cwd, env: { PATH: path, HOME: cwd, TMPDIR: cwd },
      signal: t.signal, timeout: 20000 })).stdout;
  const project = async (...args) => JSON.parse(await cli('project', ...args, '--json'));
  async function measure(file, out) {
    hits.length = 0;
    await cli('-n', '-q', '-o', 'modules.k6.downloads-disabled=true', '-o', 'settings.artifactsDir=' + out, file);
    const result = JSON.parse(await cli('inspect', out));
    assert.equal(result.summary.count, hits.length);
    const users = Map.groupBy(hits, hit => hit.path);
    assert.deepEqual(new Set(users.keys()), new Set(['/cart/1', '/cart/2', '/cart/3', '/cart/4']));
    // Native k6 includes the ramp in holdFor. Measure actual arrivals, excluding CLI overhead.
    const span = hits.at(-1).at - hits[0].at;
    assert.ok(span >= 3300 && span < 4600, 'expected four seconds of traffic, saw ' + span + 'ms');
    const starts = [...users.values()].map(group => group[0].at);
    assert.ok(starts.at(-1) - starts[0] >= 600, 'expected a gradual ramp to four users');
    for (const [user, group] of users)
      assert.ok(group.length >= 10, 'expected sustained traffic for ' + user);
    t.diagnostic(out + ': ' + hits.length + ' requests in ' + Math.round(span) + ' ms');
  }

  await measure('load.yaml', 'original');
  hits.length = 0;
  const review = await project('pack', 'load.yaml');
  const pin = ['--revision', review.revision];
  assert.deepEqual(await project('pack', 'load.yaml', '--output', 'bundle.json', ...pin), review);
  await rm(join(cwd, 'load.yaml'));
  await rm(join(cwd, 'cart.js'));
  const { plan } = await project('inspect', 'bundle.json', '--frozen', ...pin);
  assert.deepEqual(plan.executions.map(e => [e.executor, e.users, e.iterations, e.rampMs, e.durationMs]),
    [['k6', 4, null, 1000, 4000]]);
  assert.deepEqual(await project('unpack', 'bundle.json', '--output', 'copy', ...pin), review);
  assert.equal(await readFile(join(cwd, 'copy/load.yaml'), 'utf8'), yaml);
  assert.equal(await readFile(join(cwd, 'copy/cart.js'), 'utf8'), script);
  assert.deepEqual(hits, []);
  await measure('copy/load.yaml', 'replay');
});
