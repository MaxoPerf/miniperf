// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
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

const csv = '\uFEFFtitle,Title\r\n"Atlas, café",Reference\r\n"Sea ""Bird""",Fiction\r\n';
const origin = 'https://books.invalid';
const query = '/books?q=${csv.title}';
function project(scenario = {}, execution = {}) {
  return {
    execution: [{ scenario: 'search', executor: 'k6', loadSource: 'yaml', concurrency: 5, iterations: 3, ...execution }],
    scenarios: { search: { dataSources: ['books.csv'], defaultAddress: origin, requests: [query], ...scenario } },
  };
}

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'k6-csv-pack-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'shop.yaml');
  const data = join(root, 'books.csv');
  const archive = join(root, 'project.json');
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      [resolve('dist/cli.js'), 'project', ...args, '--json'], { cwd: root, timeout: 20000, signal: t.signal });
    return JSON.parse(stdout);
  };
  await writeFile(data, csv);
  await writeFile(file, stringify(project()));
  return { root, file, data, archive, cli };
}

test('generated k6 binds one reviewed CSV, detects drift and restores exact bytes', async t => {
  const { root, file, archive, data } = await fixture(t);
  await writeFile(join(root, 'unused.csv'), 'password\nprivate\n');
  await writeFile(join(root, 'generated.js'), 'throw Error("do not import")');
  const source = '# Original catalog\n' + stringify(project({
    requests: [{ transaction: 'Browse', do: [
      query, { url: origin + '/type?locale=en&name=${csv.Title}', label: 'Category' },
    ] }],
  }));
  await writeFile(file, source);
  const review = previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(asset => asset.path), ['books.csv', 'shop.yaml']);
  assert.deepEqual(review.bindings, { secret: [], env: [] });
  await writeFile(data, csv.replace('Atlas', 'Edited'));
  assert.notEqual(previewJourneyBundle(file).revision, review.revision);
  await assert.rejects(packJourney(file, archive, review.revision), /revision mismatch/i);
  assert.equal(existsSync(archive), false);
  await writeFile(data, csv);
  assert.deepEqual(await packJourney(file, archive, review.revision), review);
  await rm(data);
  const { plan, ...manifest } = await inspectFrozenJourneyBundle(archive, review.revision);
  assert.deepEqual(manifest, review);
  assert.equal(plan.version, 2);
  assert.equal(plan.k6Csv, true);
  assert.equal(Object.hasOwn(plan, 'locustCsv'), false);
  assert.deepEqual(previewLoadWorkers(plan, 2).map(w => w.executions[0].totalIterations), [9, 6]);
  const copy = join(root, 'copy');
  assert.deepEqual(await unpackJourney(archive, copy, review.revision), review);
  assert.equal(await readFile(join(copy, 'books.csv'), 'utf8'), csv);
  assert.equal(await readFile(join(copy, 'shop.yaml'), 'utf8'), source);
  assert.deepEqual(previewJourneyBundle(join(copy, 'shop.yaml')), review);
});

test('k6 and Locust share one CSV while retaining independent approvals and worker budgets', async t => {
  const { file, archive, cli, data } = await fixture(t);
  const config = project({ defaultAddress: undefined, requests: [origin + query] });
  config.execution.push({ scenario: 'category', executor: 'locust', concurrency: 3, iterations: 2 });
  config.scenarios.category = { dataSources: ['books.csv'], requests: [origin + '/type?q=${csv.Title}'] };
  const source = stringify(config).replace('loadSource:', 'load-source:').replace('dataSources:', 'data-sources:');
  await writeFile(file, source);
  const review = previewJourneyBundle(file);
  assert.deepEqual(review.assets.map(a => a.path), ['books.csv', 'shop.yaml']);
  assert.deepEqual(await cli('pack', file, '-output', archive, '-revision', review.revision), review);
  const inspected = await cli('inspect', archive, '--revision', review.revision, '--frozen', '--workers', '2');
  const sdk = await inspectFrozenJourneyBundle(archive, review.revision);
  assert.deepEqual(inspected, { ...sdk, workers: previewLoadWorkers(sdk.plan, 2) });
  assert.equal(inspected.plan.k6Csv, true);
  assert.equal(inspected.plan.locustCsv, true);
  assert.equal(inspected.plan.maxWorkers, 3);
  assert.deepEqual(inspected.workers.map(w => w.executions.map(e => [e.executor, e.totalIterations])),
    [[['k6', 9], ['locust', 4]], [['k6', 6], ['locust', 2]]]);
  assert.doesNotMatch(JSON.stringify(inspected), /Atlas|Fiction|Reference|books\.invalid/);
  // A later reference to the same file cannot replace the earlier column requirements.
  for (const header of ['title', 'Title']) {
    await writeFile(data, header + '\nExample\n');
    assert.throws(() => previewJourneyBundle(file), Error, header);
  }
});

test('execution.files on a native k6 script does not imply generated CSV substitution', async t => {
  const { root, file, archive } = await fixture(t);
  const config = project({}, { files: ['books.csv'] });
  config.scenarios.search = { script: 'native.js' };
  await writeFile(join(root, 'native.js'), 'const input = open("./books.csv");');
  await writeFile(file, stringify(config));
  const { revision } = previewJourneyBundle(file);
  await packJourney(file, archive, revision);
  const { plan } = await inspectFrozenJourneyBundle(archive, revision);
  for (const key of ['k6Csv', 'locustCsv']) assert.equal(Object.hasOwn(plan, key), false);
});

test('generated k6 CSV packing rejects conflicting schedules, offsets and sources', async t => {
  const { root, file } = await fixture(t);
  await writeFile(join(root, 'other.csv'), csv);
  for (const config of [
    ...[undefined, [], 'books.csv', ['missing.csv'], ['../books.csv'], ['books.csv', 'other.csv'],
      [{ path: 'books.csv' }]].map(dataSources => project({ dataSources })),
    ...[{ loadSource: undefined }, { loadSource: 'script' }, { 'load-source': 'yaml' },
      { files: ['books.csv'] }, { env: { TEST_TITLE: 'test' } }, { iterations: 0 },
      { concurrency: undefined }, { holdFor: '1s' }].map(row => project({}, row)),
    ...['dataOffset', 'data-offset'].flatMap(key => [project({ [key]: 0 }), project({}, { [key]: 1 })]),
    project({ 'data-sources': ['books.csv'] }), project({ requests: ['/unused'] }),
  ]) {
    await writeFile(file, stringify(config));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(config));
  }
  const source = stringify(project({ requests: [{ url: query, label: 'Search' }] }));
  for (const bad of [source.replace('concurrency: 5', 'concurrency: 010'), source.replace('label: Search', 'label: yes')]) {
    assert.notEqual(source, bad);
    await writeFile(file, bad);
    assert.throws(() => previewJourneyBundle(file), /unambiguous/i);
  }
});

test('generated k6 accepts CSV fields only as complete, public, same-origin query values', async t => {
  const { file } = await fixture(t);
  const field = '${csv.title}';
  for (const bad of [
    'https://other.invalid' + query, '/books/' + field, '/books?' + field + '=1',
    '/books?q=prefix' + field, query + '-suffix', query + field, query + '#section',
    '/books?q=${csv.TITLE}', '/books?q=${title}', '/books?q=${env.TITLE}',
    '/books?%74oken=' + field, '/books?api%5Fkey=private', query + '&%74oken=private',
    { url: query, label: field }, { url: query, body: field, method: 'POST' },
    { url: query, headers: { 'X-Name': field } },
  ]) {
    // Always include a valid use, so an unused-dataset check cannot hide an invalid request.
    await writeFile(file, stringify(project({ requests: [query, bad] })));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(bad));
  }
});

test('k6 validates complete CSV contents on pack and rechecks even a recomputed archive revision', async t => {
  const { root, file, archive, data } = await fixture(t);
  for (const invalid of [
    '', 'title\n', 'title\n"unclosed', 'title,title\na,b\n', 'title,name\na\n', 'title\na\nb,c\n',
    ...['first-name', '9name', 'é', 'constructor', '__proto__', 'prototype', 'session', 'token']
      .map(key => 'title,' + key + '\na,b\n'),
  ]) {
    await writeFile(data, invalid);
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(invalid));
  }
  const files = {
    'shop.yaml': (await readFile(file)).toString('base64'),
    'books.csv': Buffer.from('title\nAtlas\nBroken,extra\n').toString('base64'),
  };
  const { payload, summary } = checked({ version: 1, entry: 'shop.yaml', files, bindings: { secret: [], env: [] } });
  await writeFile(archive, JSON.stringify({ ...payload, revision: summary.revision }));
  assert.deepEqual(await inspectJourneyBundle(archive), summary);
  await assert.rejects(inspectFrozenJourneyBundle(archive, summary.revision));
  const copy = join(root, 'copy');
  await assert.rejects(unpackJourney(archive, copy, summary.revision));
  assert.equal(existsSync(copy), false);
});
