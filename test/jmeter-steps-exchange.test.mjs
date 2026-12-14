import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { stringify } from 'yaml';
import { compilePortableJmeter } from '../dist/journey/api-portable-jmeter.js';
import { loadProject } from '../dist/journey/bundle.js';
import {
  checked,
  inspectFrozenJourneyBundle,
  packJourney,
  previewJourneyBundle,
  previewLoadWorkers,
  unpackJourney,
} from '../dist/journey/exchange.js';

const url = 'https://shop.invalid/catalog';
function project() {
  return {
    execution: [{ executor: 'jmeter', scenario: 'books', concurrency: 5, iterations: 3 }],
    scenarios: {
      books: {
        steps: [
          { id: 'list', request: { url, method: 'GET', status: 200, extract: { book: '$.books[0].id' } } },
          {
            id: 'buy',
            request: {
              url: url + '/buy',
              method: 'POST',
              status: 201,
              headers: { 'x-shop': 'reviewed-value', 'content-type': 'text/plain;charset=UTF-8' },
              body: 'public text',
              query: { item: '${book}' },
            },
          },
        ],
      },
    },
  };
}

async function setup(t) {
  const root = await mkdtemp(join(tmpdir(), 'jmeter-steps-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return { root, file: join(root, 'load.yaml'), archive: join(root, 'project.json') };
}

test('JMeter step bundle retains only the original YAML and previews real worker partitions', async (t) => {
  const { root, file, archive } = await setup(t);
  const input = project();
  input.execution[0].executor = 'http';
  input.scenarios.books.steps[1].request.headers['x-mode'] = 'yes';
  const { files } = compilePortableJmeter(stringify({ version: 1, ...input }));
  const source = '# keep this comment\n' + files['load.yaml'];
  await writeFile(file, source);
  await writeFile(join(root, 'plan.jmx'), 'not an input');
  await writeFile(join(root, 'correlation.groovy'), 'throw new Error()');
  const review = previewJourneyBundle(file);
  assert.deepEqual(
    review.assets.map((asset) => asset.path),
    ['load.yaml'],
  );
  assert.deepEqual(review.bindings, { secret: [], env: [] });
  assert.deepEqual(await packJourney(file, archive, review.revision), review);
  const inspected = await inspectFrozenJourneyBundle(archive, review.revision);
  assert.doesNotMatch(JSON.stringify(inspected), /shop\.invalid|reviewed-value|public text|\.groovy|\.jmx/);
  const { plan } = inspected;
  assert.equal(plan.version, 2);
  assert.equal(plan.maxWorkers, 5);
  assert.equal(plan.users, 5);
  assert.deepEqual(
    plan.executions.map((e) => [e.name, e.executor, e.users, e.iterations, e.runtime]),
    [['books', 'jmeter', 5, 3, false]],
  );
  assert.deepEqual(
    previewLoadWorkers(plan, 2).map((w) => [w.users, w.executions[0].totalIterations]),
    [
      [3, 9],
      [2, 6],
    ],
  );
  const dest = join(root, 'copy');
  await unpackJourney(archive, dest, review.revision);
  assert.deepEqual(await readdir(dest), ['load.yaml']);
  assert.equal(await readFile(join(dest, 'load.yaml'), 'utf8'), source);
  await writeFile(file, source.replace('public text', 'another body'));
  await assert.rejects(packJourney(file, join(root, 'changed.json'), review.revision), /revision/);
});

test('classic scenarios retain their own assets and budget in a mixed JMeter step project', async (t) => {
  const { root, file, archive } = await setup(t);
  const config = project();
  for (const [name, executor, scenario] of [
    ['classic', 'jmeter', { requests: [url] }],
    ['locust', 'locust', { requests: [url] }],
    ['native', 'k6', { script: 'main.js' }],
  ]) {
    config.execution.push({ scenario: name, executor, concurrency: 2, iterations: 4 });
    config.scenarios[name] = scenario;
  }
  await writeFile(join(root, 'main.js'), 'throw Error("must never be loaded")');
  await writeFile(file, stringify(config));
  const { revision, assets } = previewJourneyBundle(file);
  assert.deepEqual(
    assets.map((a) => a.path),
    ['load.yaml', 'main.js'],
  );
  await packJourney(file, archive, revision);
  const { plan } = await inspectFrozenJourneyBundle(archive, revision);
  assert.equal(plan.users, 11);
  assert.equal(plan.maxWorkers, 2);
  assert.deepEqual(
    plan.executions.map((e) => e.executor),
    ['jmeter', 'jmeter', 'locust', 'k6'],
  );
  assert.deepEqual(
    previewLoadWorkers(plan, 2).map((w) => w.users),
    [6, 5],
  );
});

test('JMeter steps reject extra instructions, bindings, assets and unsupported load settings', async (t) => {
  const { file } = await setup(t);
  for (const change of [
    (c) => {
      c.version = 1;
    },
    (c) => {
      c.settings = {};
    },
    (c) => {
      c['included-configs'] = ['unsafe.yaml'];
    },
    ...[
      { executor: 'locust' },
      { executor: 'k6' },
      { concurrency: 0 },
      { concurrency: 10001 },
      { iterations: 0 },
      { iterations: 1.5 },
      { env: {} },
      { files: ['items.csv'] },
      { loadSource: 'yaml' },
      { rampUp: '10s' },
    ].map((edit) => (c) => Object.assign(c.execution[0], edit)),
    ...[
      { script: 'unsafe.jmx' },
      { requests: [url] },
      { dataSources: ['items.csv'] },
      { steps: [] },
      { steps: null },
      { tools: {} },
      { headers: { 'X-Scope': 'header' } },
      { defaultAddress: 'https://shop.invalid' },
    ].map((edit) => (c) => Object.assign(c.scenarios.books, edit)),
    ...[
      { ai: { mode: 'runtime', instruction: 'Do not execute' } },
      { id: 'list' },
      { call: 'demo.run' },
      { hooks: {} },
    ].map((edit) => (c) => Object.assign(c.scenarios.books.steps[1], edit)),
    ...[
      { url: 'file:///etc/hosts' },
      { url: 'https://shop.invalid/${secret.ID}' },
      { status: 0 },
      { headers: { Authorization: 'PRIVATE' } },
      { query: { item: '${unknown}' } },
      { body: '${__groovy(code)}' },
      { followRedirects: true },
      { 'body-file': 'hidden.txt' },
    ].map((edit) => (c) => Object.assign(c.scenarios.books.steps[1].request, edit)),
  ]) {
    const config = project();
    change(config);
    await writeFile(file, stringify(config));
    assert.throws(
      () => previewJourneyBundle(file),
      (e) => !e.message.includes('PRIVATE'),
      JSON.stringify(config),
    );
  }
});

test('ambiguous YAML cannot change generated JMeter requests during handoff', async (t) => {
  const { file } = await setup(t);
  const source = stringify(project());
  for (const text of [
    source.replace('status: 200', 'status: !custom 200'),
    source.replace('status: 200', 'status: &status 200').replace('status: 201', 'status: *status'),
    source.replace('status: 201', 'status: 201\n          status: 500'),
    source.replace('x-shop: reviewed-value', 'true: bypass\n            "true": reviewed-value'),
    source.replace('body: public text', 'body: yes'),
    source.replace(
      'body: public text',
      'body: ok\n          followRedirects: false\n          follow-redirects: false',
    ),
  ]) {
    assert.notEqual(text, source);
    await writeFile(file, text);
    assert.throws(() => previewJourneyBundle(file));
  }
  const ordinary = project();
  delete ordinary.execution[0].executor;
  assert.equal(loadProject(Buffer.from(stringify(ordinary)), 'load.yaml'), undefined);
  assert.equal(loadProject(Buffer.from(stringify({ ...ordinary, version: 1 })), 'load.yaml'), undefined);
});

test('frozen JMeter inspection revalidates untrusted content even after recomputing its manifest', async (t) => {
  const { archive } = await setup(t);
  for (const change of ['sidecar', 'script', 'credential', 'binding']) {
    const config = project();
    if (change === 'script') config.scenarios.books.script = 'extra.groovy';
    if (change === 'credential') config.scenarios.books.steps[0].request.headers = { Cookie: 'PRIVATE' };
    const files = { 'load.yaml': Buffer.from(stringify(config)).toString('base64') };
    if (change === 'sidecar') files['extra.groovy'] = Buffer.from('throw new Error()').toString('base64');
    const { payload, summary } = checked({
      version: 1,
      entry: 'load.yaml',
      files,
      bindings: { secret: [], env: change === 'binding' ? ['TARGET'] : [] },
    });
    await writeFile(archive, JSON.stringify({ ...payload, revision: summary.revision }));
    await assert.rejects(
      inspectFrozenJourneyBundle(archive, summary.revision),
      (e) => !e.message.includes('PRIVATE'),
      change,
    );
  }
});
