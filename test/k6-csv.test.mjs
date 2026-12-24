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
const native = { skip: !process.env.MINIPERF_K6_PATH, timeout: 60000 };
const titles = ['rowprivateA, "café" +&%#=/?', 'rowprivateB', 'rowprivateC'];
const template = '/search?q=${csv.title}';

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'k6-csv-'));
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
  async function run(scenario, execution = {}, expected = 0, options = {}) {
    const out = await mkdtemp(join(cwd, 'out-'));
    const config = {
      settings: { artifactsDir: out, env: { 'csv.title': 'ENV_SHOULD_NOT_WIN' } },
      modules: { k6: { path: process.env.MINIPERF_K6_PATH, 'downloads-disabled': true, ...options } },
      reporting: [{ module: 'passfail', criteria: ['fail>0'] }],
      execution: [{ executor: 'k6', scenario: 'shop', 'load-source': 'yaml', concurrency: 1, iterations: 1, ...execution }],
      scenarios: { shop: { defaultAddress: origin, requests: [template], ...scenario } },
    };
    await writeFile(join(cwd, 'run.yaml'), stringify(config));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('K6_')));
    const { code, stdout, stderr } = await promisify(execFile)(process.execPath, [cli, '-n', 'run.yaml'],
      { cwd, env: { ...env, HOME: cwd }, signal: t.signal, timeout: 20000 })
      .then(result => ({ ...result, code: 0 }), error => error);
    const output = stdout + stderr;
    assert.doesNotMatch(output, /rowprivate/);
    for (const file of await readdir(out, { recursive: true, withFileTypes: true })) {
      if (!file.isFile()) continue;
      assert.notEqual(file.name, 'generated.js');
      const contents = await readFile(join(file.parentPath, file.name), 'utf8');
      assert.doesNotMatch(contents, /rowprivate/);
    }
    if (expected === 'invalid') {
      assert.ok(Number.isInteger(code) && code > 0, output);
      assert.match(output.replaceAll(cwd, ''), /csv|cmdline|data[- ]?(sources|offset)/i);
      assert.deepEqual(hits, []);
      return;
    }
    assert.equal(code, expected, output);
    assert.ok(hits.length, output);
    const rows = (await readFile(join(out, 'maxoperf-kpis.ldjson'), 'utf8')).trim().split('\n').map(JSON.parse);
    return rows.filter(row => row.sample_kind === 'transaction' && row.label !== 'COMBINED');
  }
  return { hits, run, cwd };
}

function count(rows, label, outcome) {
  return rows.filter(row => row.label === label && row.outcome === outcome)
    .reduce((sum, row) => sum + row.count, 0);
}

test('k6 shares the iteration cursor across users and labels by the authored template', native, async t => {
  const { hits, run } = await fixture(t);
  const rows = await run({ dataSources: ['books.csv'] }, { concurrency: 2, iterations: 2 });
  // Two independent per-user cursors would never reach the third row.
  assert.deepEqual(hits.map(([, params]) => params).sort(), [...titles, titles[0]].map(value => [['q', value]]).sort());
  assert.equal(count(rows, template, 'all'), 4);
});

// feature: workloadKeys/data-offset
for (const offset of ['data-offset', 'dataOffset']) {
  test('k6 ' + offset + ' reuses one row per iteration without leaking it on HTTP failures', native, async t => {
    const { run, hits } = await fixture(t);
    const rows = await run({
      'data-sources': ['books.csv'], [offset]: 5,
      requests: [template, { url: '/failed?q=${csv.title}', label: 'unavailable' }],
    }, { iterations: 4 }, 3);
    assert.deepEqual(hits, [2, 0, 1, 2].flatMap(row =>
      ['/search', '/failed'].map(path => [path, [['q', titles[row]]]])));
    assert.equal(count(rows, template, 'passed'), 4);
    assert.equal(count(rows, 'unavailable', 'failed_error_code'), 4);
  });
}

test('k6 rejects invalid CSV plans before sending even the first request', native, async t => {
  const { run, cwd } = await fixture(t);
  await writeFile(join(cwd, 'bad.csv'), 'title\n"rowprivate');
  await run({ requests: ['/search?q=${csv.missing}'] }, {}, 'invalid');
  await run({ dataSources: ['books.csv'] }, { 'load-source': undefined }, 'invalid');
  await run({ dataSources: ['books.csv'] }, {}, 'invalid', { cmdline: '--http-debug=full' });
  for (const bad of [
    { dataSources: ['bad.csv'] },
    { dataOffset: 1.5 },
    { requests: ['/first', '/search?q=${csv.missing}'] },
    { requests: ['/first', '/search?q=prefix-${csv.title}'] },
    { requests: [{ url: template, headers: { 'X-Title': '${csv.missing}' } }] },
  ]) await run({ dataSources: ['books.csv'], ...bad }, {}, 'invalid');
});
