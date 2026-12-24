// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  inspectFrozenJourneyBundle, inspectJourneyBundle, packJourney, previewJourneyBundle,
  previewLoadWorkers, unpackJourney,
} from '@maxoperf/miniperf';
import { checked } from '../dist/journey/exchange.js';

const cli = resolve('dist/cli.js');
const run = promisify(execFile);
const books = ['rowprivateA, "café" +&%#=/?', 'rowprivateB', 'rowprivateC', 'rowprivateD', 'rowprivateE'];
const csv = '\uFEFFtitle,code\r\n' + books.map((title, index) =>
  '"' + title.replaceAll('"', '""') + '",edition-' + index + '\r\n').join('');
const search = '/search?locale=en&q=${csv.title}';
const confirm = '/confirm?edition=${csv.code}&name=${csv.title}';

function project(scenario = {}, execution = {}) {
  return {
    execution: [{ executor: 'gatling', scenario: 'catalog', loadSource: 'yaml', concurrency: 3, iterations: 2, ...execution }],
    scenarios: { catalog: {
      defaultAddress: 'https://books.invalid', dataSources: ['books.csv'],
      requests: [search, { url: confirm, label: 'confirm' }], ...scenario,
    } },
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'gatling-csv-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'catalog.yaml');
  const data = join(root, 'books.csv');
  const archive = join(root, 'project.json');
  await writeFile(file, stringify(project()));
  await writeFile(data, csv);
  return { root, file, data, archive };
}

test('Gatling CSV CLI and SDK freeze identical assets, revisions and uneven worker budgets', async t => {
  const { root, file, data, archive } = await fixture(t);
  const command = async (...args) => JSON.parse((await run(process.execPath, [cli, 'project', ...args, '--json'],
    { cwd: root, timeout: 20000, signal: t.signal })).stdout);
  const source = stringify(project()).replace('loadSource:', 'load-source:').replace('dataSources:', 'data-sources:');
  await writeFile(file, source);
  await writeFile(join(root, 'ignored.csv'), 'other\nunused\n');
  const review = previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(asset => asset.path), ['books.csv', 'catalog.yaml']);
  assert.deepEqual(review.bindings, { secret: [], env: [] });
  await writeFile(data, csv.replace('rowprivateB', 'changed'));
  await assert.rejects(packJourney(file, archive, review.revision), /revision mismatch/i);
  assert.equal(existsSync(archive), false);
  await writeFile(data, csv);
  assert.deepEqual(await command('pack', file, '--output', archive, '--revision', review.revision), review);
  await rm(data);
  const sdk = await inspectFrozenJourneyBundle(archive, review.revision);
  assert.equal(sdk.plan.version, 2);
  assert.equal(sdk.plan.gatlingCsv, true);
  assert.equal(sdk.plan.maxWorkers, 3);
  for (const key of ['locustCsv', 'k6Csv']) assert.equal(Object.hasOwn(sdk.plan, key), false);
  const inspected = await command('inspect', archive, '--frozen', '--revision', review.revision, '--workers', '2');
  assert.deepEqual(inspected, { ...sdk, workers: previewLoadWorkers(sdk.plan, 2) });
  assert.deepEqual(inspected.workers.map(w => w.executions[0]), [
    { name: 'catalog', executor: 'gatling', users: 2, totalIterations: 4 },
    { name: 'catalog', executor: 'gatling', users: 1, totalIterations: 2 },
  ]);
  assert.doesNotMatch(JSON.stringify(inspected), /rowprivate|edition-|books\.invalid/);
  const copy = join(root, 'copy');
  assert.deepEqual(await unpackJourney(archive, copy, review.revision), review);
  assert.equal(await readFile(join(copy, 'books.csv'), 'utf8'), csv);
  assert.equal(await readFile(join(copy, 'catalog.yaml'), 'utf8'), source);
});

test('a shared k6 CSV grants Gatling CSV capability only when its own requests use rows', async t => {
  const { root, file, data } = await fixture(t);
  const config = project({ dataSources: undefined, requests: ['/health'] });
  config.execution.push({ executor: 'k6', scenario: 'index', loadSource: 'yaml', concurrency: 2, iterations: 3 });
  config.scenarios.index = { dataSources: ['books.csv'], requests: ['https://books.invalid' + search] };
  async function inspect(name) {
    await writeFile(file, stringify(config));
    const { revision } = previewJourneyBundle(file);
    const archive = join(root, name);
    await packJourney(file, archive, revision);
    return inspectFrozenJourneyBundle(archive, revision);
  }
  const health = await inspect('health.json');
  assert.equal(health.plan.k6Csv, true);
  assert.equal(Object.hasOwn(health.plan, 'gatlingCsv'), false);
  config.scenarios.catalog = project({ requests: ['/edition?code=${csv.code}'] }).scenarios.catalog;
  const mixed = await inspect('mixed.json');
  assert.equal(mixed.plan.k6Csv, true);
  assert.equal(mixed.plan.gatlingCsv, true);
  assert.deepEqual(mixed.assets.map(a => a.path), ['books.csv', 'catalog.yaml']);
  for (const column of ['code', 'title']) {
    await writeFile(data, column + '\nvalue\n');
    assert.throws(() => previewJourneyBundle(file));
  }
});

test('Gatling CSV pack rejects schedule overrides, unreviewed sources and non-query bindings', async t => {
  const { root, file } = await fixture(t);
  await writeFile(join(root, 'other.csv'), csv);
  const slot = '${csv.title}';
  for (const config of [
    ...[undefined, [], 'books.csv', ['../books.csv'], ['missing.csv'], ['books.csv', 'other.csv'],
      [{ path: 'books.csv' }]].map(dataSources => project({ dataSources })),
    ...[{ loadSource: undefined }, { loadSource: 'script' }, { 'load-source': 'yaml' },
      { concurrency: undefined }, { iterations: 0 }, { holdFor: '1s' }, { files: ['books.csv'] },
      { env: { TEST_TITLE: 'changed' } }].map(row => project({}, row)),
    ...['dataOffset', 'data-offset'].flatMap(key => [project({ [key]: 0 }), project({}, { [key]: 1 })]),
    project({ requests: ['/unused'] }),
    ...['https://other.invalid' + search, '/books/' + slot, '/books?' + slot + '=1',
      '/books?q=prefix' + slot, search + '-suffix', search + '#fragment', '/books?q=${csv.Title}',
      '/books?%74oken=' + slot, { url: search, label: slot }, { url: search, label: '#{title}' }, { url: search, body: slot },
      { url: search, headers: { 'X-Title': slot } }, { url: confirm, label: 'request-1' },
      { transaction: 'Nested', do: [search] }].map(request => project({ requests: [search, request] })),
  ]) {
    await writeFile(file, stringify(config));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(config));
  }
});

test('Gatling CSV rejects invalid rows even after the archive revision is recomputed', async t => {
  const { root, file, data, archive } = await fixture(t);
  for (const bad of ['', 'title,code\n', 'title,title,code\nx,y,z\n', 'title,code,token\nx,y,z\n',
    'title,code\n"unclosed', csv + 'missing-column\n']) {
    await writeFile(data, bad);
    assert.throws(() => previewJourneyBundle(file));
  }
  const files = {
    'catalog.yaml': (await readFile(file)).toString('base64'),
    'books.csv': (await readFile(data)).toString('base64'),
  };
  const { payload, summary } = checked({ version: 1, entry: 'catalog.yaml', files, bindings: { secret: [], env: [] } });
  await writeFile(archive, JSON.stringify({ ...payload, revision: summary.revision }));
  assert.deepEqual(await inspectJourneyBundle(archive), summary);
  await assert.rejects(inspectFrozenJourneyBundle(archive, summary.revision));
  const copy = join(root, 'copy');
  await assert.rejects(unpackJourney(archive, copy, summary.revision));
  assert.equal(existsSync(copy), false);
});

test('native Gatling pairs requests by iteration and two uneven workers replay the one-worker CSV sequence', {
  timeout: 360000, skip: !process.env.MINIPERF_GATLING_PROJECT && 'Requires the offline Gatling Maven bundle',
}, async t => {
  const { root, file, archive } = await fixture(t);
  const hits = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    // Return the chosen row to this virtual user only. Checking the cookie on
    // confirmation catches swapped rows even if aggregate distributions agree.
    if (url.pathname === '/search') {
      res.setHeader('Set-Cookie', 'choice=' + books.indexOf(url.searchParams.get('q')) + '; Path=/');
    }
    hits.push([url.pathname, [...url.searchParams], url.pathname === '/search' ? null : req.headers.cookie]);
    const failed = url.pathname === '/confirm' && url.searchParams.get('edition') === 'edition-4';
    res.writeHead(failed ? 503 : 200, { 'Cache-Control': 'no-store' }).end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const config = project({ defaultAddress: 'http://127.0.0.1:' + server.address().port });
  await writeFile(file, stringify(config));
  const { revision } = previewJourneyBundle(file);
  await packJourney(file, archive, revision);
  const { plan } = await inspectFrozenJourneyBundle(archive, revision);
  const cwd = join(root, 'unpacked');
  await unpackJourney(archive, cwd, revision);

  async function launch(name, execution, offsetKey, offset, expected) {
    const out = join(root, name);
    const local = structuredClone(config);
    local.execution[0].concurrency = execution.users;
    if (offsetKey) local.scenarios.catalog[offsetKey] = offset;
    local.settings = { artifactsDir: out };
    await writeFile(join(cwd, 'run.yaml'), stringify(local));
    const result = await run(process.execPath, [cli, '-n', 'run.yaml'],
      { cwd, timeout: 100000, signal: t.signal }).then(r => ({ ...r, code: 0 }), err => err);
    const log = result.stdout + result.stderr;
    assert.doesNotMatch(log, /rowprivate|edition-[0-4]/);
    const failures = expected.filter(i => i === 4).length;
    assert.equal(result.code, failures ? 1 : 0, log);
    const requests = hits.splice(0);
    const wanted = expected.flatMap(i => [
      ['/search', [['locale', 'en'], ['q', books[i]]], null],
      ['/confirm', [['edition', 'edition-' + i], ['name', books[i]]], 'choice=' + i],
    ]);
    if (execution.users === 1) assert.deepEqual(requests, wanted);
    else assert.deepEqual(requests.sort(), wanted.sort());
    const rows = (await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
    const count = (label, outcome) => rows.filter(r =>
      r.sample_kind === 'request' && r.label === label && r.outcome === outcome)
      .reduce((sum, r) => sum + r.count, 0);
    assert.equal(count('request-1', 'passed'), expected.length);
    assert.equal(count('confirm', 'passed'), expected.length - failures);
    assert.equal(count('confirm', 'failed_error_code'), failures);
    for (const entry of await readdir(out, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:ldjson|jsonl|log)$/.test(entry.name)) continue;
      const bytes = await readFile(join(entry.parentPath, entry.name));
      assert.ok(!bytes.includes('rowprivate') && !bytes.includes('edition-4'), entry.name);
    }
    return requests;
  }

  const [whole] = previewLoadWorkers(plan, 1);
  const [first, second] = previewLoadWorkers(plan, 2);
  const full = await launch('full', whole.executions[0], undefined, 0, [0, 1, 2, 3, 4, 0]);
  const left = await launch('left', first.executions[0], 'dataOffset', 0, [0, 1, 2, 3]);
  const right = await launch('right', second.executions[0], 'data-offset', first.executions[0].totalIterations, [4, 0]);
  assert.deepEqual([...left, ...right].sort(), full.sort());
});

test('portable Gatling without a dataset preserves request bodies and overrides headers per action', {
  timeout: 120000, skip: !process.env.MINIPERF_GATLING_PROJECT && 'Requires the offline Gatling Maven bundle',
}, async t => {
  const { root, file, archive } = await fixture(t);
  const hits = [];
  const server = createServer(async (req, res) => {
    const bytes = [];
    for await (const chunk of req) bytes.push(chunk);
    hits.push([req.method, req.url, req.headers['x-edition'], Buffer.concat(bytes).toString()]);
    res.writeHead(200).end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const body = 'Café "A"\nvolume two';
  const config = project({
    defaultAddress: 'http://127.0.0.1:' + server.address().port,
    headers: { 'X-Edition': 'original' },
    requests: [
      { url: '/save', label: 'Save book', method: 'POST', headers: { 'x-edition': 'revised' }, body },
      '/read',
    ],
  }, {concurrency: 1, iterations: 1});
  delete config.scenarios.catalog.dataSources;
  await writeFile(file, stringify(config));
  const { revision } = previewJourneyBundle(file);
  await packJourney(file, archive, revision);
  const { plan } = await inspectFrozenJourneyBundle(archive, revision);
  assert.equal(plan.gatlingCsv, undefined);
  const cwd = join(root, 'copy');
  await unpackJourney(archive, cwd, revision);
  await run(process.execPath, [cli, 'catalog.yaml'], { cwd, timeout: 100000, signal: t.signal });
  assert.deepEqual(hits, [['POST', '/save', 'revised', body], ['GET', '/read', 'original', '']]);
});
