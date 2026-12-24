// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import {
  inspectFrozenJourneyBundle, packJourney, previewJourneyBundle, unpackJourney,
} from '@maxoperf/miniperf';
import { checked } from '../dist/journey/exchange.js';

const csv = 'title,Title\r\n"Atlas, café",Reference\r\n"Sea ""Bird""",Fiction\r\n';
const base = 'https://books.invalid';
const search = base + '/search?q=${csv.title}';

function project(scenario = {}, execution = {}) {
  return {
    execution: [{ scenario: 'catalog', executor: 'locust', concurrency: 3, iterations: 2, ...execution }],
    scenarios: { catalog: { dataSources: ['books.csv'], requests: [search], ...scenario } },
  };
}

async function workspace(t) {
  const root = await mkdtemp(join(tmpdir(), 'locust-csv-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, 'shop.yaml');
  const data = join(root, 'books.csv');
  const archive = join(root, 'packed.json');
  const copy = join(root, 'copy');
  const cli = async (...args) => {
    const { stdout } = await promisify(execFile)(process.execPath,
      [resolve('dist/cli.js'), 'project', ...args, '--json'], { cwd: root, timeout: 20000 });
    return JSON.parse(stdout);
  };
  await writeFile(data, csv);
  await writeFile(file, stringify(project()));
  return { root, file, data, archive, copy, cli };
}

test('Locust SDK binds the reviewed CSV bytes and restores the original after a local edit', async t => {
  const { root, file, data, archive, copy } = await workspace(t);
  await writeFile(join(root, 'ignored.csv'), 'password\nprivate\n');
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
  assert.equal(plan.locustCsv, true);
  assert.deepEqual(plan.executions.map(e => [e.executor, e.users, e.iterations]), [['locust', 3, 2]]);
  assert.deepEqual(await unpackJourney(archive, copy, review.revision), review);
  assert.equal(await readFile(join(copy, 'books.csv'), 'utf8'), csv);
  assert.deepEqual(previewJourneyBundle(join(copy, 'shop.yaml')), review);
});

// feature: cliFlags/workers
test('Locust CLI packs data-sources, inspects uneven workers and unpacks without disclosing CSV cells', async t => {
  const { file, archive, copy, cli } = await workspace(t);
  const config = project({
    'default-address': base,
    requests: [{ transaction: 'Browse', do: [
      '/search?q=${csv.title}', { url: '/category?lang=en&q=${csv.Title}', label: 'Category' },
    ] }],
  });
  const camel = stringify(config);
  await writeFile(file, camel);
  const sdk = previewJourneyBundle(file);
  const original = copy + '.json';
  await packJourney(file, original, sdk.revision);
  const { plan } = await inspectFrozenJourneyBundle(original, sdk.revision);
  const source = '# Reviewed catalog\n' + camel.replace('dataSources:', 'data-sources:');
  await writeFile(file, source);
  const review = await cli('pack', file);
  assert.deepEqual(review, previewJourneyBundle(file));
  assert.deepEqual(review.assets[0], sdk.assets[0]);
  assert.equal(review.assets[0].path, 'books.csv');
  assert.deepEqual(await cli('pack', file, '-revision', review.revision, '-output', archive), review);
  const inspection = await cli('inspect', archive, '--frozen', '--revision', review.revision, '--workers', '2');
  assert.deepEqual(inspection.plan, plan);
  assert.deepEqual(inspection.workers.map(w => [w.users, w.executions[0].totalIterations]), [[2, 4], [1, 2]]);
  assert.doesNotMatch(JSON.stringify(inspection), /Atlas|Reference|Fiction|books\.invalid/);
  assert.deepEqual(await cli('unpack', archive, '--revision', review.revision, '--output', copy), review);
  assert.equal(await readFile(join(copy, 'books.csv'), 'utf8'), csv);
  assert.equal(await readFile(join(copy, 'shop.yaml'), 'utf8'), source);
});

test('portable Locust requires one adjacent used CSV and reserves offsets for the worker', async t => {
  const { file, root } = await workspace(t);
  await mkdir(join(root, 'nested'));
  for (const path of ['nested/books.csv', 'other.csv', 'books.txt']) await writeFile(join(root, path), csv);
  const bad = [
    ...[undefined, [], 'books.csv', ['nested/books.csv'], ['missing.csv'], ['books.txt'],
      ['books.csv', 'other.csv'], [{ path: 'books.csv' }]].map(dataSources => project({ dataSources })),
    project({ 'data-sources': ['books.csv'] }),
    project({ requests: [base + '/browse'] }),
    project({ script: 'locustfile.py' }),
    ...['dataOffset', 'data-offset'].flatMap(key => [project({ [key]: 0 }), project({}, { [key]: 1 })]),
  ];
  for (const config of bad) {
    await writeFile(file, stringify(config));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(config));
  }
});

test('CSV substitutions are restricted to whole URL query values and exact header names', async t => {
  const { file } = await workspace(t);
  const field = '${csv.title}';
  for (const request of [
    'https://' + field + '.invalid/search', base + '/' + field, base + '/search?' + field + '=1',
    base + '/search?q=prefix' + field, search + 'suffix', search + field,
    search + '&%74oken=private', search + '&api%5Fkey=private',
    base + '/search?q=${csv.TITLE}', base + '/search?q=${title}', base + '/search?q=${env.TITLE}',
    { url: search, label: field }, { url: search, method: 'POST', body: field },
    { url: search, headers: { 'X-Title': field } },
  ]) {
    await writeFile(file, stringify(project({ requests: [request] })));
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(request));
  }
});

test('Locust CSV headers must be public, unique ASCII identifiers and rows must match width', async t => {
  const { file, data } = await workspace(t);
  for (const invalid of [
    '', 'title\n', 'title\n"unclosed\n', 'title,title\na,b\n', 'title,\na,b\n', 'title,author\na\n', 'title\na\nb,c\n',
    ...['0name', 'class-name', 'café', 'private key', 'token', 'password', 'api_key',
      'constructor', '__proto__', 'prototype'].map(key => 'title,' + key + '\na,b\n'),
  ]) {
    await writeFile(data, invalid);
    assert.throws(() => previewJourneyBundle(file), Error, JSON.stringify(invalid));
  }
});

test('a recomputed manifest cannot authorize malformed CSV on frozen inspection or restore', async t => {
  const { archive, copy, cli } = await workspace(t);
  const source = stringify(project());
  const files = {
    'shop.yaml': Buffer.from(source).toString('base64'),
    'books.csv': Buffer.from('title\nAtlas\nBroken,extra\n').toString('base64'),
  };
  const { payload, summary } = checked({ version: 1, entry: 'shop.yaml', files, bindings: { secret: [], env: [] } });
  await writeFile(archive, JSON.stringify({ ...payload, revision: summary.revision }));
  assert.deepEqual(await cli('inspect', archive), summary);
  await assert.rejects(inspectFrozenJourneyBundle(archive, summary.revision));
  await assert.rejects(cli('inspect', archive, '--frozen', '--revision', summary.revision), error => {
    assert.equal(typeof error.code, 'number');
    assert.doesNotMatch(error.stdout + error.stderr, /Atlas|Broken/);
    return true;
  });
  await assert.rejects(unpackJourney(archive, copy, summary.revision));
  assert.equal(existsSync(copy), false);
});

test('CSV packing rejects a schedule or label that would change in local YAML',async t=>{
  const { file }=await workspace(t);
  const source=stringify(project({requests:[{url:search,label:'catalog'}]}));
  for(const bad of [source.replace('concurrency: 3','concurrency: 010'),source.replace('label: catalog','label: yes')]){
    assert.notEqual(bad,source);
    await writeFile(file,bad);
    assert.throws(()=>previewJourneyBundle(file),/unambiguous/i);
  }
});
