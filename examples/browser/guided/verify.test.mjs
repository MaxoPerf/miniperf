// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cp, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const bin = fileURLToPath(new URL('../../../dist/cli.js', import.meta.url));

test('session-transfer.yaml carries the cookie both ways and fails when the server rejects it', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-session-'));
  let accept = true;
  const seen = [];
  const server = createServer((request, response) => {
    const signedIn = accept && /(^|; )session=demo/.test(request.headers.cookie ?? '');
    seen.push(request.url + ' ' + signedIn);
    if (request.url === '/login') return response.writeHead(204, { 'set-cookie': 'session=demo; Path=/' }).end();
    response.writeHead(signedIn ? 200 : 401, { 'content-type': 'text/html' }).end(signedIn ? '<h1>Signed in</h1>' : '<h1>Signed out</h1>');
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { server.close(); await rm(dir, { recursive: true, force: true }); });
  let project = await readFile(new URL('session-transfer.yaml', import.meta.url), 'utf8');
  // A loaded CI runner can need more than the default 15 s to launch a cold browser.
  const browser = { name: 'chrome', timeout: '60s', executablePath: process.env.MINIPERF_TEST_CHROME };
  project = project.replace('browser: chrome', 'browser: ' + JSON.stringify(browser));
  await writeFile(join(dir, 'run.yaml'), project);
  const run = async () => {
    const env = { ...process.env, SHOP_URL: 'http://127.0.0.1:' + server.address().port };
    const result = await promisify(execFile)(process.execPath, [bin, 'run', 'run.yaml', '--env', 'SHOP_URL', '--trust-tools'], { cwd: dir, env, timeout: 150_000 })
      .catch(error => error);
    return { code: result.code ?? 0, output: result.stdout + result.stderr };
  };
  const passed = await run();
  assert.equal(passed.code, 0, passed.output);
  assert.ok(seen.includes('/account true') && seen.includes('/whoami true'), seen.join('\n'));
  accept = false;
  const failed = await run();
  assert.notEqual(failed.code, 0, failed.output);
});

test('tool-sources.yaml calls a Python, a command and an HTTP tool, and a wrong answer fails the run', async t => {
  let factor = 1;
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    const result = JSON.parse(body).arguments.cents * factor;
    response.setHeader('content-type', 'application/json').end(JSON.stringify({ schemaVersion: 1, result }));
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const results = await mkdtemp(join(tmpdir(), 'mp-tools-'));
  t.after(async () => { server.close(); await rm(results, { recursive: true, force: true }); });
  for (const file of ['price.py', 'tax.mjs']) await cp(new URL(file, import.meta.url), join(results, file));
  const project = await readFile(new URL('tool-sources.yaml', import.meta.url), 'utf8');
  await writeFile(join(results, 'tool-sources.yaml'), project.replace(':41418/', ':' + server.address().port + '/'));
  const run = () => promisify(execFile)(process.execPath, [bin, 'run', 'tool-sources.yaml', '--trust-tools'], { cwd: results, timeout: 60_000 }).catch(error => error);
  const passed = await run();
  assert.equal(passed.code ?? 0, 0, passed.stdout + passed.stderr);
  factor = 2;
  assert.notEqual((await run()).code ?? 0, 0);
});
