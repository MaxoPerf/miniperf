// tier: integration
// Every kind of installer (archive, npm packages, Python wheels) from a warm cache offline, with a broken download, through a proxy and from a mirror.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { connect } from 'node:net';
import { mkdtemp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import * as tar from 'tar';
import { installEngine } from '../dist/installers/index.js';

const exec = promisify(execFile);
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const scratch = async t => { const dir = await mkdtemp(join(tmpdir(), 'miniperf-sources-')); t.after(() => rm(dir, {recursive: true, force: true, maxRetries: 10})); return dir; };
const dead = 'http://127.0.0.1:9/'; // nothing listens here: a publisher that cannot be reached

/** A local server that serves `files` by path and records every request. */
async function serve(t, files) {
  const hits = [];
  const server = createServer((req, res) => {
    hits.push(req.url);
    const body = files[new URL(req.url, 'http://x').pathname];
    if (body === undefined) { res.writeHead(404); res.end(); } else res.end(body);
  });
  server.listen(0, '127.0.0.1'); server.unref(); await once(server, 'listening');
  t.after(() => server.closeAllConnections() ?? server.close());
  return {hits, origin: `http://127.0.0.1:${server.address().port}`};
}

/** A forward proxy that tunnels CONNECT (undici) and forwards absolute-URL requests (npm). It counts what passes through. */
async function proxy(t) {
  const seen = [];
  const server = createServer((req, res) => {
    seen.push(req.url);
    const target = new URL(req.url);
    req.pipe(request({host: target.hostname, port: target.port, path: target.pathname + target.search, method: req.method, headers: req.headers}, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res); }));
  });
  server.on('connect', (req, socket, head) => {
    seen.push('CONNECT ' + req.url);
    const [host, port] = req.url.split(':');
    const out = connect(Number(port), host, () => { socket.write('HTTP/1.1 200 Connection Established\r\n\r\n'); out.write(head); out.pipe(socket); socket.pipe(out); });
    out.on('error', () => socket.destroy()); socket.on('error', () => out.destroy());
  });
  server.listen(0, '127.0.0.1'); server.unref(); await once(server, 'listening');
  t.after(() => server.closeAllConnections() ?? server.close());
  return {seen, url: `http://127.0.0.1:${server.address().port}`};
}

const noTemp = async dir => assert.deepEqual((await readdir(dir)).filter(name => name.startsWith('.stage') || name === '.downloads'), [], 'no staging or download folder is left');

// ---- archive ---------------------------------------------------------------------------------------------------------------------------------
async function archive(t) {
  const src = join(await scratch(t), 'src');
  await mkdir(join(src, 'tool-1.0', 'bin'), {recursive: true});
  await writeFile(join(src, 'tool-1.0', 'bin', 'tool'), 'tool 1.0\n');
  const file = join(src, 'tool.tgz');
  await tar.c({file, gzip: true, cwd: src}, ['tool-1.0']);
  const bytes = await readFile(file);
  const table = origin => ({tool: [() => ({kind: 'archive', version: '1.0', format: 'tar.gz', check: 'bin/tool', archive: {url: origin + '/tool.tgz', sha256: sha256(bytes), file: 'tool.tgz'}})]});
  return {bytes, table};
}

test('archive: a mirror is tried first, and the publisher serves what the mirror lacks', async t => {
  const {bytes, table} = await archive(t);
  const mirror = await serve(t, {'/m/tool.tgz': bytes});
  const publisher = await serve(t, {'/tool.tgz': bytes});
  const first = await scratch(t);
  await installEngine('tool', {toolsDir: first, mirror: mirror.origin + '/m'}, table(publisher.origin));
  assert.deepEqual([mirror.hits, publisher.hits], [['/m/tool.tgz'], []], 'the mirror served it');
  assert.equal(await readFile(join(first, 'tool', '1.0', 'bin', 'tool'), 'utf8'), 'tool 1.0\n');
  const second = await scratch(t);
  await installEngine('tool', {toolsDir: second, mirror: mirror.origin + '/empty'}, table(publisher.origin));
  assert.deepEqual(publisher.hits, ['/tool.tgz'], 'a mirror without the file falls back to the publisher');
  await assert.rejects(installEngine('tool', {toolsDir: await scratch(t), mirror: 'ftp://mirror.example/'}, table(dead)), /Invalid native tool mirror/);
});

test('archive: a proxy carries the download, and a warm cache needs no network at all', async t => {
  const {bytes, table} = await archive(t);
  const origin = await serve(t, {'/tool.tgz': bytes});
  const via = await proxy(t);
  const toolsDir = await scratch(t);
  await installEngine('tool', {toolsDir, proxy: via.url}, table(origin.origin));
  assert.ok(via.seen.some(line => line.startsWith('CONNECT 127.0.0.1')), via.seen.join());
  const requests = origin.hits.length;
  await installEngine('tool', {toolsDir, offline: true}, table(origin.origin));
  assert.equal(origin.hits.length, requests, 'the warm install made no request');
  await noTemp(toolsDir);
});

test('archive: a file with the right digest that is not an archive stops the install and leaves nothing', async t => {
  const garbage = Buffer.from('this is not a gzip archive at all');
  const origin = await serve(t, {'/tool.tgz': garbage});
  const toolsDir = await scratch(t);
  const table = {tool: [() => ({kind: 'archive', version: '1.0', format: 'tar.gz', check: 'bin/tool', archive: {url: origin.origin + '/tool.tgz', sha256: sha256(garbage), file: 'tool.tgz'}})]};
  await assert.rejects(installEngine('tool', {toolsDir}, table), /^PrerequisiteError: tool: /);
  assert.deepEqual(await readdir(join(toolsDir, 'tool')), []);
  await assert.rejects(stat(join(toolsDir, 'tools.json')), {code: 'ENOENT'});
});

// ---- Python wheels ---------------------------------------------------------------------------------------------------------------------------
/** A minimal wheel, written with Python's zipfile (the same Python that the test needs for pip). */
async function wheel(t) {
  const file = join(await scratch(t), 'fixturepkg-1.0-py3-none-any.whl');
  const info = 'fixturepkg-1.0.dist-info/';
  const script = `import sys, zipfile
info = ${JSON.stringify(info)}
with zipfile.ZipFile(sys.argv[1], 'w') as z:
    z.writestr('fixturepkg/__init__.py', 'VALUE = 42\\n')
    z.writestr(info + 'METADATA', 'Metadata-Version: 2.1\\nName: fixturepkg\\nVersion: 1.0\\n')
    z.writestr(info + 'WHEEL', 'Wheel-Version: 1.0\\nGenerator: test\\nRoot-Is-Purelib: true\\nTag: py3-none-any\\n')
    z.writestr(info + 'RECORD', 'fixturepkg/__init__.py,,\\n' + info + 'METADATA,,\\n' + info + 'WHEEL,,\\n' + info + 'RECORD,,\\n')`;
  await exec((await python()).name, ['-I', '-c', script, file]);
  return readFile(file);
}

async function python() {
  for (const name of ['python3', 'python']) {
    try { const {stdout} = await exec(name, ['-I', '-c', 'import sys;print("%d.%d" % sys.version_info[:2])']); return {name, version: stdout.trim()}; } catch { /* try the next name */ }
  }
  assert.fail('These tests need a Python 3 on PATH to run pip');
}

async function pythonPin(url, bytes) {
  const found = await python();
  return {found, table: {fixturepkg: [() => ({kind: 'python', version: '1.0', packages: ['fixturepkg'], python: found.version,
    rows: [{name: 'fixturepkg', version: '1.0', arch: process.arch, url, sha256: sha256(bytes)}]})]}};
}

test('python: a mirror, a proxy, a warm cache and a broken wheel', async t => {
  const bytes = await wheel(t);
  const name = 'fixturepkg-1.0-py3-none-any.whl';
  const mirror = await serve(t, {['/m/' + name]: bytes});
  const publisher = await serve(t, {['/' + name]: bytes});
  const {found, table} = await pythonPin(`${publisher.origin}/${name}`, bytes);
  const opts = dir => ({toolsDir: dir, python: found.name});
  // mirror first
  const viaMirror = await scratch(t);
  await installEngine('fixturepkg', {...opts(viaMirror), mirror: mirror.origin + '/m'}, table);
  assert.deepEqual([mirror.hits, publisher.hits], [['/m/' + name], []]);
  assert.equal(await readFile(join(viaMirror, 'python', 'fixturepkg', '__init__.py'), 'utf8'), 'VALUE = 42\n');
  // warm cache, no network and a publisher that is gone
  const gone = await pythonPin(dead + name, bytes);
  await installEngine('fixturepkg', {...opts(viaMirror), offline: true}, gone.table);
  await noTemp(viaMirror);
  // proxy
  const via = await proxy(t);
  await installEngine('fixturepkg', {...opts(await scratch(t)), proxy: via.url}, table);
  assert.ok(via.seen.some(line => line.startsWith('CONNECT 127.0.0.1')), via.seen.join());
  // a changed byte: the digest stops it before pip runs
  const flipped = Buffer.from(bytes); flipped[flipped.length - 30] ^= 1;
  const bad = await serve(t, {['/' + name]: flipped});
  const broken = await scratch(t);
  await assert.rejects(installEngine('fixturepkg', opts(broken), (await pythonPin(`${bad.origin}/${name}`, bytes)).table), /fixturepkg: .*Could not download and verify/);
  await assert.rejects(stat(join(broken, 'python')), {code: 'ENOENT'});
  // a file with the right digest that is not a wheel: pip refuses it and nothing is installed
  const junk = Buffer.from('not a wheel');
  const notWheel = await serve(t, {['/' + name]: junk});
  const refused = await scratch(t);
  await assert.rejects(installEngine('fixturepkg', opts(refused), (await pythonPin(`${notWheel.origin}/${name}`, junk)).table), /fixturepkg: pip could not install/);
  await assert.rejects(stat(join(refused, 'python')), {code: 'ENOENT'});
  await noTemp(refused);
});

// ---- npm packages ----------------------------------------------------------------------------------------------------------------------------
async function npmPackage(t) {
  const src = join(await scratch(t), 'src');
  await mkdir(join(src, 'package'), {recursive: true});
  await writeFile(join(src, 'package', 'package.json'), JSON.stringify({name: 'fixturepkg', version: '1.0.0'}));
  await writeFile(join(src, 'package', 'index.js'), 'module.exports = 42;\n');
  const file = join(src, 'fixturepkg-1.0.0.tgz');
  await tar.c({file, gzip: true, cwd: src}, ['package']);
  const bytes = await readFile(file);
  const lock = resolved => ({name: 'fixture', version: '1.0.0', lockfileVersion: 3, requires: true,
    packages: {'': {name: 'fixture', version: '1.0.0', dependencies: {fixturepkg: '1.0.0'}},
      'node_modules/fixturepkg': {version: '1.0.0', resolved, integrity: 'sha512-' + createHash('sha512').update(bytes).digest('base64')}}});
  const table = resolved => ({fixturepkg: [() => ({kind: 'npm', version: '1.0.0', lock: lock(resolved), check: 'node_modules/fixturepkg/package.json'})]});
  return {bytes, table};
}

test('npm: a mirror registry, a proxy, a warm cache and a broken tarball', async t => {
  // npm retries a failed tarball with long waits; nothing here needs a second try.
  const retries = process.env.npm_config_fetch_retries;
  process.env.npm_config_fetch_retries = '0';
  t.after(() => { if (retries === undefined) delete process.env.npm_config_fetch_retries; else process.env.npm_config_fetch_retries = retries; });
  const {bytes, table} = await npmPackage(t);
  const path = '/fixturepkg/-/fixturepkg-1.0.0.tgz';
  // the registry host of the lock is replaced by the mirror
  const mirror = await serve(t, {[path]: bytes});
  const viaMirror = await scratch(t);
  await installEngine('fixturepkg', {toolsDir: viaMirror, mirror: mirror.origin}, table('https://registry.npmjs.org' + path));
  assert.ok(mirror.hits.includes(path), mirror.hits.join());
  const requests = mirror.hits.length;
  assert.equal(await readFile(join(viaMirror, 'fixturepkg', '1.0.0', 'node_modules', 'fixturepkg', 'index.js'), 'utf8'), 'module.exports = 42;\n');
  // warm cache: the second install fetches nothing and works with downloads off
  await installEngine('fixturepkg', {toolsDir: viaMirror, offline: true}, table('https://registry.npmjs.org' + path));
  assert.equal(mirror.hits.length, requests);
  await noTemp(viaMirror);
  // a missing package is refused while offline
  await assert.rejects(installEngine('fixturepkg', {toolsDir: await scratch(t), offline: true}, table('https://registry.npmjs.org' + path)), /fixturepkg: .*downloads are disabled/);
  // proxy
  const origin = await serve(t, {[path]: bytes});
  const via = await proxy(t);
  await installEngine('fixturepkg', {toolsDir: await scratch(t), proxy: via.url}, table(origin.origin + path));
  // npm opens a tunnel or asks for the whole URL.
  assert.ok(['CONNECT ' + new URL(origin.origin).host, origin.origin + path].some(way => via.seen.includes(way)), via.seen.join());
  // a changed byte fails npm's integrity check and leaves nothing
  const flipped = Buffer.from(bytes); flipped[flipped.length - 20] ^= 1;
  const bad = await serve(t, {[path]: flipped});
  const broken = await scratch(t);
  await assert.rejects(installEngine('fixturepkg', {toolsDir: broken}, table(bad.origin + path)), /fixturepkg: npm could not install/);
  assert.deepEqual(await readdir(broken), []);
});
