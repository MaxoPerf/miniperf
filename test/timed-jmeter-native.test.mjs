// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const entry = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('native JMeter adds the ramp to the hold before and after frozen project exchange', {
  timeout: 100000, skip: !process.env.MINIPERF_JMETER_PATH && 'Requires native JMeter',
}, async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'timed-native-jmeter-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const hits = [];
  const server = createServer((req, res) => {
    hits.push({ path: req.url, method: req.method, at: performance.now() });
    setTimeout(() => res.end('ok'), 50);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.close(); server.closeAllConnections(); });
  const yaml = `execution:
  - executor: jmeter
    scenario: cart
    concurrency: 4
    rampUp: 5s
    holdFor: 3s
scenarios:
  cart:
    requests:
      - label: Cart
        method: GET
        url: http://127.0.0.1:${server.address().port}/cart
`;
  await writeFile(join(cwd, 'load.yaml'), yaml);
  const cli = async (...args) => (await promisify(execFile)(process.execPath, [entry, ...args], {
    cwd, signal: t.signal, timeout: 40000,
    env: { ...process.env, HOME: cwd, TMPDIR: cwd, HEAP: '-Xms64m -Xmx256m',
      JAVA_TOOL_OPTIONS: '-XX:ActiveProcessorCount=2' },
  })).stdout;
  const project = async (...args) => JSON.parse(await cli('project', ...args, '--json'));

  async function measure(file, out) {
    hits.length = 0;
    await cli('-n', '-q', '-o', 'modules.jmeter.downloads-disabled=true',
      '-o', 'settings.captureErrorBodies=false', '-o', 'settings.artifactsDir=' + out, file);
    const dir = join(cwd, out);
    const native = (await readdir(dir)).filter(name => name.startsWith('jmeter-'));
    assert.equal(native.length, 1);
    const jmx = await readFile(join(dir, native[0], 'generated.jmx'), 'utf8');
    assert.match(jmx, /name="ThreadGroup\.num_threads">4</);
    assert.match(jmx, /name="ThreadGroup\.ramp_time">5</);
    assert.match(jmx, /name="ThreadGroup\.scheduler">true</);
    assert.match(jmx, /name="ThreadGroup\.duration">8</);
    assert.match(jmx, /name="LoopController\.loops">-1</);

    const { summary } = JSON.parse(await cli('inspect', out));
    assert.equal(summary.count, hits.length);
    assert.ok(hits.length && hits.every(hit => hit.path === '/cart' && hit.method === 'GET'));
    // Check native threads independently of connection reuse, JVM startup and CLI teardown.
    const jtl = await readFile(join(dir, native[0], 'samples.jtl'), 'utf8');
    const [header, ...rows] = jtl.trim().split(/\r?\n/).map(line => line.split(','));
    assert.equal(rows.length, hits.length);
    const users = Map.groupBy(rows, row => row[header.indexOf('threadName')]);
    assert.equal(users.size, 4);
    const starts = [];
    for (const [user, samples] of users) {
      assert.ok(samples.length >= 10, 'expected sustained traffic for ' + user);
      starts.push(Number(samples[0][header.indexOf('timeStamp')]));
    }
    // JTL records the first HTTP sample after sampler initialization, not thread creation.
    // Four users over 5s start 1.25s apart. Require at least two thirds of the nominal 3.75s spread.
    const spread = Math.max(...starts) - Math.min(...starts);
    assert.ok(spread >= 2500, out + ': expected staggered first samples, saw ' + spread + 'ms');
    const span = hits.at(-1).at - hits[0].at;
    assert.ok(span >= 7200 && span < 8600, 'expected eight seconds of traffic, saw ' + span + 'ms');
    t.diagnostic(out + ': ' + hits.length + ' requests, first samples ' + spread + ' ms apart, traffic in ' + Math.round(span) + ' ms');
  }

  await measure('load.yaml', 'original');
  hits.length = 0;
  const review = await project('pack', 'load.yaml');
  const pin = ['--revision', review.revision];
  assert.deepEqual(await project('pack', 'load.yaml', '--output', 'bundle.json', ...pin), review);
  await rm(join(cwd, 'load.yaml'));
  const { plan } = await project('inspect', 'bundle.json', '--frozen', ...pin);
  assert.deepEqual(plan.executions.map(e => [e.executor, e.users, e.iterations, e.rampMs, e.durationMs]),
    [['jmeter', 4, null, 5000, 8000]]);
  assert.deepEqual(await project('unpack', 'bundle.json', '--output', 'copy', ...pin), review);
  assert.equal(await readFile(join(cwd, 'copy/load.yaml'), 'utf8'), yaml);
  assert.deepEqual(hits, []);
  await measure('copy/load.yaml', 'replay');
});
