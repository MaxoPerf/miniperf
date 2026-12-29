// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer, request} from 'node:http';
import {connect} from 'node:net';
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const password = 'made-up-password';
async function listen(t, handler) {
  const seen = [];
  const server = createServer((req, res) => { seen.push({url: req.url, ...req.headers}); handler(req, res); }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return {seen, port: server.address().port};
}
async function start(t, cachePort) {
  const dir = await mkdtemp(join(tmpdir(), 'download-cache-')), log = join(dir, 'log');
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const {port} = free.address();
  await new Promise(done => free.close(done));
  const child = spawn(process.execPath, ['scripts/ci/cache/server.mjs', log],
    {env: {...process.env, NODE_OPTIONS: '', CI_CACHE_PORT: String(port), CI_CACHE_URL: `http://127.0.0.1:${cachePort}`, CI_CACHE_PASSWORD: password}, stdio: 'inherit'});
  t.after(async () => { child.kill(); await once(child, 'close').catch(() => {}); await rm(dir, {recursive: true, force: true}); });
  const get = (path, headers = {}) => new Promise((done, fail) => request({host: '127.0.0.1', port, path, headers}, async res => {
    let body = '';
    try { for await (const chunk of res.setEncoding('utf8')) body += chunk; } catch (error) { return fail(error); }
    done({status: res.statusCode, body});
  }).on('error', fail).end());
  for (let i = 0; i < 100 && !await get('/_ready').then(() => true, () => false); i++) await new Promise(done => setTimeout(done, 100));
  // The program gets its answer a moment before the line is written.
  const lines = async (count = 0) => {
    for (let i = 0;; i++) {
      const read = (await readFile(log, 'utf8').catch(() => '')).split('\n').slice(0, -1).map(line => JSON.parse(line));
      if (read.length >= count || i === 100) return read;
      await new Promise(done => setTimeout(done, 100));
    }
  };
  return {get, port, lines};
}

test('a listed file comes from the cache, which gets our login and nothing of the program', async t => {
  const cache = await listen(t, (req, res) => res.writeHead(200, {'x-cache': 'HIT', 'content-type': 'text/html'}).end('<a href="https://files.pythonhosted.org/packages/six.whl">'));
  const {get, lines} = await start(t, cache.port);
  assert.equal((await get('/registry.npmjs.org/ms/-/ms-2.1.3.tgz', {'x-secret': 'yes'})).status, 200);
  assert.equal(cache.seen[0].url, '/registry.npmjs.org/ms/-/ms-2.1.3.tgz');
  assert.equal(cache.seen[0].authorization, 'Basic ' + Buffer.from('ci:' + password).toString('base64'));
  assert.equal(cache.seen[0]['x-secret'], undefined);
  // An index names its files with full addresses; they have to lead back to this process.
  assert.match((await get('/pypi.org/simple/six/')).body, /href="http:\/\/127\.0\.0\.1:\d+\/files\.pythonhosted\.org\/packages\/six\.whl"/);
  assert.deepEqual((await lines(2)).map(({via, hit}) => [via, hit]), [['cache', 'HIT'], ['cache', 'HIT']]);
  assert.ok(!JSON.stringify(await lines()).includes(password));
});

test('a request with a login of its own, or for a host that is not listed, never reaches the cache', async t => {
  const cache = await listen(t, (req, res) => res.end('cache'));
  const source = await listen(t, (req, res) => res.end('source'));
  const {get, lines} = await start(t, cache.port);
  // The form that apt uses. Port and address make it a source of this test.
  assert.equal((await get(`http://127.0.0.1:${source.port}/file`)).body, 'source');
  assert.equal((await get(`http://127.0.0.1:${source.port}/private`, {authorization: 'Bearer own'})).body, 'source');
  assert.equal(source.seen[0].authorization, undefined);
  assert.equal(source.seen[1].authorization, 'Bearer own');
  assert.equal(cache.seen.length, 0);
  assert.deepEqual((await lines(2)).map(({via, why}) => [via, why]), [['source', 'not listed'], ['source', 'own login']]);
});

test('a source that hangs at the cache does not hold up the other sources', async t => {
  const waiting = [];
  const cache = await listen(t, (req, res) => req.url.startsWith('/registry.npmjs.org/') ? waiting.push(res) : res.writeHead(200, {'x-cache': 'HIT'}).end('here'));
  const {get} = await start(t, cache.port);
  const slow = Array.from({length: 40}, (_, i) => get(`/registry.npmjs.org/slow${i}`));
  while (waiting.length < 16) await new Promise(done => setTimeout(done, 20));
  const answer = await Promise.race([get('/pypi.org/simple/six/'), new Promise(done => setTimeout(done, 5000))]);
  assert.equal(answer?.body, 'here');
  const release = setInterval(() => { for (const res of waiting.splice(0)) res.end('late'); }, 10);
  await Promise.all(slow);
  clearInterval(release);
});

// Bug: a cache that sent headers and then stalled counted as working, so a file that broke off was asked for there again and again.
test('a file that the cache breaks off comes from the source next, and after three the cache gets a rest', async t => {
  const cache = await listen(t, (req, res) => {
    if (req.url.includes('whole')) return res.end('whole');
    if (req.url.includes('refused')) return res.destroy();
    res.writeHead(200, {'content-length': 100}).write('part');
    if (req.url.includes('cut')) setTimeout(() => res.destroy(), 50);
  });
  const {get, port, lines} = await start(t, cache.port);
  const asked = path => cache.seen.filter(({url}) => url === path).length;
  // A program that gives up by itself says nothing about the cache.
  for (const n of [1, 2, 3, 4]) await new Promise(done => {
    const call = request({host: '127.0.0.1', port, path: '/v2/left' + n}, res => res.once('data', () => call.destroy())).on('error', () => {}).on('close', done);
    call.end();
  });
  // Docker has no source here and gets a 502, which shows that the cache was not asked.
  await assert.rejects(get('/v2/cut1'));
  assert.equal((await get('/v2/cut1')).status, 502);
  assert.equal(asked('/v2/cut1'), 1);
  assert.equal((await get('/v2/whole1')).body, 'whole');
  await assert.rejects(get('/v2/cut2'));
  // Bug: a file that never started was counted too, so the third broken one was not seen as the third.
  assert.equal((await get('/v2/refused')).status, 502);
  await assert.rejects(get('/v2/cut3'));
  assert.equal((await get('/v2/whole2')).status, 502);
  assert.equal(asked('/v2/whole2'), 0);
  assert.deepEqual((await lines(11)).filter(({status}) => status === 502).map(({why}) => why),
    ['the cache broke it off', 'cache failed: ECONNRESET', 'cache unreachable']);
});

// Bug: pip gives up after 15 seconds, before this process noticed the stall, and so it never got the source.
test('a program that gives up on a silent cache gets the source next', async t => {
  const cache = await listen(t, (req, res) => { if (req.url.includes('part')) res.writeHead(200, {'content-length': 100}).write('part'); });
  const {get, port, lines} = await start(t, cache.port);
  await new Promise(done => {
    const call = request({host: '127.0.0.1', port, path: '/v2/part'}, res => { res.resume(); setTimeout(() => call.destroy(), 6000); }).on('error', () => {}).on('close', done);
    call.end();
  });
  // The process has to notice that the program left before it is asked again.
  await lines(1);
  await get('/_ready');
  assert.equal((await get('/v2/part')).status, 502);
  assert.equal(cache.seen.length, 1);
});

test('a request without a host or with a broken address does not end the process', async t => {
  const cache = await listen(t, (req, res) => res.end('here'));
  const {get, port} = await start(t, cache.port);
  for (const text of ['GET /file HTTP/1.0\r\n\r\n', 'GET http:// HTTP/1.0\r\n\r\n']) {
    const socket = connect(port, '127.0.0.1').on('error', () => {});
    socket.resume().end(text);
    await once(socket, 'close');
  }
  assert.equal((await get('/registry.npmjs.org/ms')).body, 'here');
});

test('Docker Hub is a direct download, except when the cache gives no answer', async t => {
  const temp = await mkdtemp(join(tmpdir(), 'download-report-')), dir = join(temp, 'download-cache');
  t.after(() => rm(temp, {recursive: true, force: true}));
  await mkdir(dir);
  await writeFile(join(dir, 'server.log'), '');
  await writeFile(join(dir, 'names.ndjson'), JSON.stringify({question: [{name: 'registry-1.docker.io'}]}) + '\n');
  const report = async line => {
    await writeFile(join(dir, 'downloads.ndjson'), JSON.stringify({host: 'docker', path: '/v2/library/node/manifests/22', ...line}) + '\n');
    const child = spawn(process.execPath, ['scripts/ci/cache/report.mjs', 'job'], {env: {...process.env, NODE_OPTIONS: '', RUNNER_TEMP: temp, REPORTS: '', GITHUB_STEP_SUMMARY: ''}, stdio: 'ignore'});
    return (await once(child, 'close'))[0];
  };
  assert.equal(await report({via: 'cache', status: 200, bytes: 5}), 1);
  assert.equal(await report({via: 'source', status: 502, bytes: 0, why: 'cache answered 404'}), 1);
  assert.equal(await report({via: 'source', status: 502, bytes: 0, why: 'no password'}), 0);
  assert.equal(await report({via: 'cache', status: 200, bytes: 5, error: 'stalled'}), 0);
});
