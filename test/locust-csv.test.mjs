// tier: e2e
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { stringify } from 'yaml';

const cli = resolve('dist/cli.js');
const native = { skip: !process.env.MINIPERF_LOCUST_PATH, timeout: 60000 };
const titles = ['rowprivateA, "café" +&%#=/?', 'rowprivateB', 'rowprivateC'];
const template = '/search?q=${csv.title}';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'locust-csv-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await writeFile(join(cwd, 'books.csv'), 'title\r\n' +
    titles.map(title => '"' + title.replaceAll('"', '""') + '"\r\n').join(''));
  const hits = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    hits.push([url.pathname, [...url.searchParams]]);
    res.writeHead(url.pathname === '/failed' ? 503 : 200).end('ok');
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  const origin = 'http://127.0.0.1:' + server.address().port;
  async function run(scenario, execution = {}, expected = 0, env = {}) {
    const out = await mkdtemp(join(cwd, 'out-'));
    const config = {
      settings: { artifactsDir: out, env: { 'csv.title': 'ENV_SHOULD_NOT_WIN' } },
      execution: [{ executor: 'locust', scenario: 'shop', ...execution }],
      scenarios: { shop: { defaultAddress: origin, requests: [template], ...scenario } },
    };
    await writeFile(join(cwd, 'run.yaml'), stringify(config));
    const { code, stdout, stderr } = await promisify(execFile)(process.execPath, [cli, '-n', 'run.yaml'],
      { cwd, env: { ...process.env, HOME: cwd, ...env }, signal: t.signal, timeout: 20000 })
      .then(result => ({ ...result, code: 0 }), error => error);
    const output = stdout + stderr;
    assert.doesNotMatch(output, /rowprivate/);
    if (expected === 'invalid') {
      assert.ok(Number.isInteger(code) && code > 0, output);
      assert.match(output, /csv|data[- ]?(sources|offset)/i);
      assert.deepEqual(hits, []);
      return;
    }
    assert.equal(code, expected, output);
    assert.ok(hits.length, output);
    const worker = (await readdir(out)).find(name => name.startsWith('locust-'));
    assert.ok(worker);
    for (const name of ['requests.json', 'samples.jsonl', 'stdout.log', 'stderr.log']) {
      assert.doesNotMatch(await readFile(join(out, worker, name), 'utf8'), /rowprivate|ENV_SHOULD_NOT_WIN/);
    }
    for (const name of await readdir(out)) {
      if (name.endsWith('.ldjson')) assert.doesNotMatch(await readFile(join(out, name), 'utf8'), /rowprivate|ENV_SHOULD_NOT_WIN/);
    }
    const rows = (await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
    return rows.filter(row => row.sample_kind === 'request' && row.outcome === 'all' && row.label !== 'COMBINED');
  }
  return { hits, run, cwd };
}

test('Locust shares the default CSV cursor across users and keeps the URL template as the label', native, async t => {
  const { hits, run } = await fixture(t);
  const rows = await run({ dataSources: ['books.csv'] }, { concurrency: 2, iterations: 2 });
  // Two independent per-user cursors would never reach the third row.
  assert.deepEqual(hits.map(([, params]) => params).sort(), [...titles, titles[0]].map(value => [['q', value]]).sort());
  assert.deepEqual([...new Set(rows.map(row => row.label))], [template]);
  assert.equal(rows.reduce((count, row) => count + row.count, 0), 4);
});

for (const offset of ['data-offset', 'dataOffset']) {
  test('Locust ' + offset + ' rotates once per request and keeps errors free of CSV values', native, async t => {
    const { run, hits } = await fixture(t);
    const rows = await run({
      'data-sources': ['books.csv'], [offset]: 5,
      requests: [template, { url: '/failed?q=${csv.title}', label: 'unavailable' }],
    }, { iterations: 4 }, 1);
    assert.deepEqual(hits, [2, 0, 1, 2].map((row, i) => [i % 2 ? '/failed' : '/search', [['q', titles[row]]]]));
    for (const label of [template, 'unavailable']) {
      assert.equal(rows.filter(row => row.label === label).reduce((sum, row) => sum + row.count, 0), 2);
    }
  });
}

test('Locust rejects invalid CSV plans before sending even the first request', native, async t => {
  const { run, cwd } = await fixture(t);
  await writeFile(join(cwd, 'bad.csv'), 'title\n"rowprivate');
  await run({ requests: ['/search?q=${csv.missing}'] }, {}, 'invalid');
  await run({ dataSources: ['books.csv'] }, { master: true, workers: 1 }, 'invalid');
  for (const bad of [
    { dataSources: ['bad.csv'] },
    { dataOffset: -1 },
    { requests: ['/first', '/search?q=${csv.missing}'] },
    { requests: ['/first', '/search?q=prefix-${csv.title}'] },
    { requests: [{ url: template, headers: { 'X-Title': '${csv.missing}' } }] },
  ]) await run({ dataSources: ['books.csv'], ...bad }, {}, 'invalid');
});

test('CSV rows cannot reach ambient Locust debug logs or reports', native, async t => {
  const { cwd, run, hits } = await fixture(t);
  const logfile = join(cwd,'ambient.log');
  const html = join(cwd,'ambient.html');
  await writeFile(join(cwd,'.locust.conf'), 'html = '+html+'\n');
  await run({ dataSources: ['books.csv'] }, { iterations: 1 }, 0,
    { LOCUST_LOGLEVEL: 'DEBUG', LOCUST_LOGFILE: logfile });
  assert.equal(hits.length, 1);
  for(const path of [logfile,html]) await assert.rejects(readFile(path), { code: 'ENOENT' });
});
