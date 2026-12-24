// tier: e2e
// Executes the guided projects that have no other test. Each one runs against a local server.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { firefox } from 'playwright-core';
import { libraryRequest } from '../examples/api/journey/server.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const bin = join(root, 'dist/cli.js');

async function scratch(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mp-guided-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function serve(t, handler) {
  const seen = [];
  const server = createServer((request, response) => {
    seen.push({ url: request.url, headers: request.headers, at: Date.now() });
    handler(request, response);
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { seen, origin: 'http://127.0.0.1:' + server.address().port };
}

/** Copy a shipped project into a scratch folder, pointing it at the local server. */
async function project(dir, file, edits = []) {
  let text = await readFile(join(root, file), 'utf8');
  for (const [from, to] of edits) {
    assert.ok(text.includes(from), file + ' no longer contains ' + from);
    text = text.replaceAll(from, to);
  }
  const target = join(dir, file.split('/').pop());
  await writeFile(target, text);
  return target;
}

async function cli(args, cwd, env = {}) {
  const result = await promisify(execFile)(process.execPath, [bin, ...args],
    { cwd, env: { ...process.env, XDG_CONFIG_HOME: join(cwd, 'config'), ...env }, timeout: 90_000, maxBuffer: 1 << 24 }).catch(error => error);
  return { code: result.code ?? 0, output: result.stdout + result.stderr };
}

test('scheduling: checkout-ramp.yaml adds users over the ramp instead of all at once', async t => {
  const dir = await scratch(t);
  const { seen, origin } = await serve(t, (request, response) => setTimeout(() => response.end('Order Confirmed!'), 100));
  const file = await project(dir, 'examples/starter/hero/checkout-ramp.yaml',
    [['http://127.0.0.1:8794', origin], ['concurrency: 25', 'concurrency: 4'], ['rampUp: 20s', 'rampUp: 4s'], ['holdFor: 8s', 'holdFor: 1s']]);
  const result = await cli(['run', file], dir);
  assert.equal(result.code, 0, result.output);
  const start = seen[0].at;
  const early = seen.filter(hit => hit.at - start < 900).length;
  const late = seen.filter(hit => hit.at - start >= 3100 && hit.at - start < 4000).length;
  assert.ok(late >= early * 2, 'early ' + early + ', late ' + late);
});

test('headers: quoted-fields.yaml sends X-Reader, and the server refuses a run without it', async t => {
  const dir = await scratch(t);
  const { seen, origin } = await serve(t, libraryRequest);
  const edits = [['http://127.0.0.1:41417', origin]];
  const passed = await cli(['run', await project(dir, 'examples/api/journey/quoted-fields.yaml', edits)], dir);
  assert.equal(passed.code, 0, passed.output);
  assert.deepEqual(seen.map(hit => hit.headers['x-reader']), ['reader', 'reader']);
  const failed = await cli(['run', await project(dir, 'examples/api/journey/quoted-fields.yaml', [...edits, ['X-Reader: reader', 'X-Other: reader']])], dir);
  assert.notEqual(failed.code, 0, failed.output);
});

test('user-isolation: state.yaml keeps each virtual user\'s own value between its visits', async t => {
  const dir = await scratch(t);
  const { seen, origin } = await serve(t, libraryRequest);
  await cp(join(root, 'examples/api/journey/lookup.yaml'), join(dir, 'lookup.yaml'));
  const result = await cli(['run', await project(dir, 'examples/api/journey/state.yaml', [['http://127.0.0.1:41417', origin]])], dir);
  assert.equal(result.code, 0, result.output);
  const visits = {};
  for (const hit of seen) visits[hit.headers['x-reader']] = (visits[hit.headers['x-reader']] ?? 0) + 1;
  assert.deepEqual(Object.values(visits), [2, 2], JSON.stringify(visits));
});

test('secrets: secrets.yaml sends the token, never saves it and stops without it', async t => {
  const dir = await scratch(t);
  const token = 'guided-token-5e1c9a';
  const { seen, origin } = await serve(t, (request, response) =>
    response.writeHead(request.headers.authorization === 'Bearer ' + token ? 200 : 401).end('{}'));
  const file = await project(dir, 'examples/browser/guided/secrets.yaml');
  const env = { LIBRARY_URL: origin, API_TOKEN: token };
  const passed = await cli(['run', file, '--env', 'LIBRARY_URL', '--secret', 'API_TOKEN'], dir, env);
  assert.equal(passed.code, 0, passed.output);
  assert.ok(!passed.output.includes(token));
  for (const entry of await readdir(dir, { recursive: true, withFileTypes: true }))
    if (entry.isFile()) assert.ok(!(await readFile(join(entry.parentPath, entry.name), 'utf8')).includes(token), entry.name);
  const sent = seen.length;
  const missing = await cli(['run', file, '--env', 'LIBRARY_URL'], dir, env);
  assert.notEqual(missing.code, 0);
  assert.match(missing.output, /Missing secret API_TOKEN/);
  assert.equal(seen.length, sent);
});

test('failure-criteria and filtered-hdr: run.yml fails on the hidden checkout error and filters its percentiles', async t => {
  const dir = await scratch(t);
  await cp(join(root, 'examples/performance/checkout'), dir, { recursive: true });
  const run = await cli(['-o', 'settings.artifactsDir=results', 'run.yml'], dir);
  assert.equal(run.code, 3, run.output);
  const all = await cli(['inspect', 'results', '--plain'], dir);
  const passed = await cli(['inspect', 'results', '--plain', '--filter=passed'], dir);
  assert.equal(all.code, 0, all.output);
  assert.equal(passed.code, 0, passed.output);
  assert.match(all.output, /all transactions 20, known failures 1,/);
  // The filter picks the population first, so its percentile comes from the 19 passing samples only.
  assert.match(passed.output, /passed transactions 19, known failures 0, avg \d+ ms\n/);
  // Plain output leaves percentiles out under 20 samples. The JSON always has them.
  const p99 = async (...filter) => JSON.parse((await cli(['inspect', 'results', ...filter], dir)).output).summary.p99Ms;
  assert.ok(await p99('--filter=passed') < await p99());
});

test('timing: quoted-fields.yaml reports at least the delay the server adds', async t => {
  const dir = await scratch(t);
  const { origin } = await serve(t, (request, response) => setTimeout(() => libraryRequest(request, response), 300));
  const file = await project(dir, 'examples/api/journey/quoted-fields.yaml', [['http://127.0.0.1:41417', origin]]);
  const result = await cli(['run', file], dir);
  assert.equal(result.code, 0, result.output);
  // Two requests in one transaction, each delayed by 300 ms.
  assert.ok(Number(/^find\s+1\s+(\d+)/m.exec(result.output)?.[1]) >= 600, result.output);
});

test('browser-families: browsers.yaml reserves a book in Firefox', { skip: !existsSync(firefox.executablePath()) && 'Playwright Firefox is not installed' }, async t => {
  const dir = await scratch(t);
  const { seen, origin } = await serve(t, libraryRequest);
  const result = await cli(['run', await project(dir, 'examples/api/journey/browsers.yaml', [['http://127.0.0.1:41417', origin]])], dir);
  assert.equal(result.code, 0, result.output);
  assert.match(seen[0].headers['user-agent'], /Firefox\//);
});

// The guide blocks of the executors that need no tool beyond Node and the ones MiniPerf manages itself.
for (const [executor, edits, hits] of [
  ['external', [], 0],
  ['k6', [], 6],
  ['vegeta', [['holdFor: 5s', 'holdFor: 2s']], 4],
]) test('executor guide: the ' + executor + ' project runs as written against a local server', async t => {
  const dir = await scratch(t);
  const { seen, origin } = await serve(t, (request, response) => response.end('atlas'));
  let block = JSON.parse(await readFile(join(root, 'site/ref/executors.json'), 'utf8'))[executor];
  block = (typeof block === 'string' ? block : JSON.stringify(block)).match(/```yaml\n([\s\S]*?)```/)[1]
    .replaceAll('http://127.0.0.1:8787', origin);
  for (const [from, to] of edits) {
    assert.ok(block.includes(from), executor + ' guide no longer contains ' + from);
    block = block.replace(from, to);
  }
  await cp(join(root, 'examples/engines/load-lab/server.mjs'), join(dir, 'examples/engines/load-lab/server.mjs'));
  // A guide may ask the reader to save a script beside the project.
  const page = JSON.parse(await readFile(join(root, 'site/ref/executors.json'), 'utf8'))[executor];
  const script = String(page).match(/```js\n([\s\S]*?)```/);
  if (executor === 'external') await writeFile(join(dir, 'probe.mjs'), script[1]);
  await writeFile(join(dir, 'project.yaml'), block);
  const result = await cli(['project.yaml'], dir);
  assert.equal(result.code, 0, result.output);
  assert.equal(seen.length, hits, result.output);
});
