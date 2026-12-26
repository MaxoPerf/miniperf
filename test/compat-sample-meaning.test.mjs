// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classicExecutors } from '../dist/executors/classic.js';
import { loadExecutors } from '../dist/executors/load.js';
import { locustPlan } from '../dist/executors/load/locust.js';
import { ResultAggregator } from '../dist/results.js';
import { runSchedule } from '../dist/scheduler.js';

async function workspace(t) {
  const dir = await mkdtemp(join(process.env.MINIPERF_QUAL_TMP ?? tmpdir(), 'sample-meaning-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const pair = (origin) => [origin + '/catalog', origin + '/item'];

test('a request cap, an arrival rate and a single URL are different plans for the same two GETs', async (t) => {
  const artifactsDir = await workspace(t);
  const scenario = { requests: pair('http://127.0.0.1') };
  const shared = { artifactsDir, scenarioId: 'shop', scenario, concurrency: 4, moduleSettings: { path: 'not-started' } };
  const messages = [];
  const ctx = { signal: t.signal, emit: async (event) => messages.push(event) };
  const plan = await locustPlan({ concurrency: 4, iterations: 3 }, scenario, artifactsDir);
  assert.deepEqual(plan.requests.map((row) => row.args.url), scenario.requests);
  assert.equal(plan.limit, 12);

  const tsung = classicExecutors.tsung.create({ ...shared, 'hold-for': '3s' }, ctx);
  await tsung.prepare(ctx);
  const dir = (await readdir(artifactsDir)).find((name) => name.startsWith('tsung-'));
  const xml = await readFile(join(artifactsDir, dir, 'generated.xml'), 'utf8');
  assert.match(xml, /<arrivalphase phase="1" duration="3" unit="second"><users interarrival="0.25" unit="second"\/>/);
  assert.deepEqual([...xml.matchAll(/<http url="([^"]+)"/g)].map((match) => match[1]), ['/catalog', '/item']);
  await assert.rejects(classicExecutors.tsung.create({ ...shared, iterations: 3 }, ctx).prepare(ctx), /iterations/);

  await classicExecutors.ab.create({ ...shared, iterations: 3 }, ctx).prepare(ctx);
  assert.ok(messages.some((event) => event.executor === 'ab' && event.kind === 'diagnostic' && /first request/.test(event.message)));
});

async function mixed(t, workloads) {
  const artifactsDir = await workspace(t);
  const paths = [];
  const server = createServer((req, res) => {
    paths.push(req.url);
    res.writeHead(200, { 'Content-Length': 2 });
    res.end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  const results = new ResultAggregator();
  const context = {
    signal: t.signal,
    reportFailure: assert.fail,
    emit: async (row) => {
      if (row.kind === 'observation') results.add(row);
      if (row.kind === 'replay-unclassified') results.addHistorical({ ...row, outcome: 'unclassified' });
    },
  };
  const modules = [];
  for (const [executor, config] of Object.entries(await workloads(origin, artifactsDir))) {
    const adapter = classicExecutors[executor] ?? loadExecutors[executor];
    modules.push(await adapter.create({
      scenarioId: 'run-' + executor, scenarioName: 'shop', artifactsDir,
      scenario: { requests: pair(origin + '/' + executor) }, ...config,
    }, context));
  }
  await runSchedule([{ modules }], { context, signal: t.signal, checkIntervalMs: 25 });
  for (const bucket of results.buckets({ outcome: 'all' })) {
    assert.equal(bucket.scenarioId, 'run-' + bucket.executor);
    assert.equal(bucket.scenarioRef, 'shop');
  }
  return { results, hits: (engine) => paths.filter((path) => path.startsWith('/' + engine + '/')) };
}

test('native python mixed KPIs keep a failed Molotov scenario separate from five successful requests', {
  skip: !process.env.MINIPERF_LOCUST_PATH || !process.env.MINIPERF_MOLOTOV_PATH,
  timeout: 45000,
}, async (t) => {
  const { results, hits } = await mixed(t, async (origin, dir) => {
    const script = join(dir, 'shop.py');
    await writeFile(script, `from molotov import scenario
@scenario()
async def browse(session):
    for url in ${JSON.stringify(pair(origin + '/molotov'))}:
        async with session.get(url) as response:
            body = await response.read()
    assert body == b'expected'
`);
    return {
      locust: { concurrency: 1, iterations: 3 },
      molotov: { concurrency: 1, iterations: 1, scenario: { script } },
    };
  });
  assert.deepEqual(hits('locust'), ['/locust/catalog', '/locust/item', '/locust/catalog']);
  assert.deepEqual(hits('molotov'), ['/molotov/catalog', '/molotov/item']);
  assert.equal(results.snapshot({ sampleKind: 'request', executor: 'locust' }).count, 3);
  assert.equal(results.snapshot({ sampleKind: 'request', executor: 'molotov' }).count, 2);
  assert.equal(results.snapshot({ sampleKind: 'request' }).outcomes.passed, 5);
  assert.equal(results.snapshot().count, 1);
  assert.equal(results.snapshot({ executor: 'molotov', label: 'browse' }).outcomes.failed_assertion, 1);
});

test('native classic mixed KPIs keep ApacheBench GET transactions separate from Tsung session requests', {
  skip: !process.env.MINIPERF_AB_PATH || !process.env.MINIPERF_TSUNG_PATH,
  timeout: 60000,
}, async (t) => {
  const { results, hits } = await mixed(t, () => ({
    ab: { concurrency: 2, iterations: 3 },
    tsung: { concurrency: 4, 'hold-for': '2s' },
  }));
  assert.deepEqual(hits('ab'), Array(6).fill('/ab/catalog'));
  assert.equal(results.snapshot().count, 6);
  const ab = results.snapshot({ executor: 'ab', sampleKind: 'transaction' });
  assert.equal(ab.count, 6);
  assert.equal(ab.responseCodes, null);
  // Tsung schedules arrivals, so compare complete sessions to observed traffic, not a fixed population.
  const traffic = hits('tsung');
  const arrivals = traffic.filter((path) => path === '/tsung/catalog').length;
  assert.ok(arrivals > 0);
  assert.equal(traffic.filter((path) => path === '/tsung/item').length, arrivals);
  assert.equal(results.snapshot({ sampleKind: 'request' }).count, 2 * arrivals);
  assert.equal(results.snapshot({ executor: 'tsung', sampleKind: 'request' }).outcomes.passed, 2 * arrivals);
});
