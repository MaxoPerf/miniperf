// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {once} from 'node:events';
import {createServer, request} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {connect} from 'node:net';
import {connect as connectSecure} from 'node:tls';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const password = 'made-up-password', login = 'Basic ' + Buffer.from('ci:' + password).toString('base64');
const listen = async (t, server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections(); server.close(); });
  return server.address().port;
};
/** forward.mjs with a proxy of this test, which notes what it is asked for and answers `proxy` to everything. */
async function start(t, {status = 200, env = {}} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'download-cache-')), log = join(dir, 'log'), seen = [];
  const cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=test', '-addext', 'subjectAltName=IP:127.0.0.1,DNS:files.test.internal-name'], {stdio: 'ignore'});
  const tls = {key: await readFile(key), cert: await readFile(cert)};
  const opened = await listen(t, createSecureServer(tls, (req, res) => res.end('opened')));
  const server = createSecureServer(tls, (req, res) => { seen.push({url: req.url, method: req.method, ...req.headers}); res.writeHead(status).end('proxy'); });
  server.on('connect', (req, socket) => {
    seen.push({url: req.url, method: 'CONNECT', ...req.headers});
    if (status !== 200) return socket.end(`HTTP/1.1 ${status} No\r\n\r\n`);
    const to = connect(opened, '127.0.0.1');
    socket.write('HTTP/1.1 200 OK\r\n\r\n');
    socket.pipe(to).pipe(socket);
    for (const end of [socket, to]) end.on('error', () => {});
  });
  const proxyPort = await listen(t, server);
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const {port} = free.address();
  await new Promise(done => free.close(done));
  const child = spawn(process.execPath, ['scripts/ci/cache/forward.mjs', log, '127.0.0.1', String(port)],
    {env: {...process.env, NODE_OPTIONS: '', NODE_NO_WARNINGS: '1', NODE_EXTRA_CA_CERTS: cert, CI_CACHE_URL: `https://127.0.0.1:${proxyPort}`, CI_CACHE_PASSWORD: password, ...env}, stdio: 'inherit'});
  t.after(async () => { child.kill(); await once(child, 'close').catch(() => {}); await rm(dir, {recursive: true, force: true}); });
  const get = (host, path, {method = 'GET', body} = {}) => new Promise((done, fail) => request({host: '127.0.0.1', port, path, method, headers: {host: host ?? `127.0.0.1:${port}`}}, async res => {
    let text = '';
    try { for await (const chunk of res.setEncoding('utf8')) text += chunk; } catch (error) { return fail(error); }
    done({status: res.statusCode, body: text});
  }).on('error', fail).end(body));
  for (let i = 0; i < 100 && !await get(undefined, '/_ready').then(() => true, () => false); i++) await new Promise(done => setTimeout(done, 100));
  // The program gets its answer a moment before the line is written.
  const lines = async (count = 0) => {
    for (let i = 0;; i++) {
      const read = (await readFile(log, 'utf8').catch(() => '')).split('\n').slice(0, -1).map(line => JSON.parse(line));
      if (read.length >= count || i === 100) return read;
      await new Promise(done => setTimeout(done, 100));
    }
  };
  return {get, port, lines, seen, ca: tls.cert};
}
/** An HTTPS request, with its first message in two parts as a slow network may bring it. */
const secure = ({port, ca}, servername) => new Promise((done, fail) => {
  const socket = connect(port, '127.0.0.1').setNoDelay(true), write = socket.write;
  socket.write = (data, ...rest) => {
    if (!Buffer.isBuffer(data) || data.length < 100) return write.call(socket, data, ...rest);
    socket.write = write;
    write.call(socket, data.subarray(0, 60));
    setTimeout(() => write.call(socket, data.subarray(60), ...rest), 50);
    return true;
  };
  let text = '';
  const client = connectSecure({socket, servername, ca, checkServerIdentity: () => undefined}, () => client.write(`GET / HTTP/1.1\r\nHost: ${servername}\r\nConnection: close\r\n\r\n`));
  client.setEncoding('utf8').on('data', chunk => { text += chunk; }).on('error', fail).on('close', () => done(text));
});

test('every HTTPS connection goes through the proxy, also to a host that nobody listed', async t => {
  const forward = await start(t);
  assert.match(await secure(forward, 'plugins.never-listed.dev'), /opened/);
  assert.deepEqual(forward.seen.map(({method, url, 'proxy-authorization': sent}) => [method, url, sent]), [['CONNECT', 'plugins.never-listed.dev:443', login]]);
  const [line] = await forward.lines(1);
  assert.deepEqual([line.host, line.via], ['plugins.never-listed.dev', 'proxy']);
  assert.ok(line.bytes > 0);
  assert.ok(!JSON.stringify(line).includes(password));
});

test('HTTP, Maven and Docker go through the proxy, each by its own way', async t => {
  const {get, seen, lines} = await start(t);
  assert.equal((await get('archive.ubuntu.com', '/ubuntu/dists/noble/Release')).body, 'proxy');
  assert.equal((await get(undefined, '/maven2/junit/junit/4.13.2/junit-4.13.2.jar')).body, 'proxy');
  assert.equal((await get(undefined, '/v2/library/node/manifests/22')).body, 'proxy');
  assert.deepEqual(seen.map(({url, 'proxy-authorization': proxied, authorization}) => [url, proxied, authorization]), [
    ['http://archive.ubuntu.com/ubuntu/dists/noble/Release', login, undefined],
    ['https://repo.maven.apache.org/maven2/junit/junit/4.13.2/junit-4.13.2.jar', login, undefined],
    ['/v2/library/node/manifests/22', undefined, login]]);
  assert.deepEqual((await lines(3)).map(({host, via}) => [host, via]), [['archive.ubuntu.com', 'proxy'], ['repo.maven.apache.org', 'proxy'], ['docker', 'proxy']]);
});

test('a host of direct never reaches the proxy', async t => {
  const forward = await start(t);
  await assert.rejects(secure(forward, 'made-up.invalid'));
  assert.equal((await forward.get('made-up.invalid', '/')).status, 502);
  assert.equal(forward.seen.length, 0);
  assert.deepEqual((await forward.lines(2)).map(({via, why}) => [via, why]), [['source', 'listed'], ['source', 'listed']]);
});

for (const [name, options, why] of [
  ['the proxy refuses the login', {status: 407}, 'proxy: 407'],
  ['the proxy cannot reach the source', {status: 503}, 'proxy: 503'],
  ['the proxy is down', {env: {CI_CACHE_URL: 'https://127.0.0.1:1'}}, 'proxy: ECONNREFUSED'],
  ['there is no password', {env: {CI_CACHE_PASSWORD: ''}}, 'no password'],
]) test(`a download comes from its source when ${name}`, async t => {
  const {get, port, lines} = await start(t, options);
  const source = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; res.end(`source ${req.method} ${body}`); });
  const host = `127.0.0.1:${await listen(t, source)}`;
  assert.equal((await get(host, '/file')).body, 'source GET ');
  assert.equal((await get(host, '/file', {method: 'POST', body: 'sent'})).body, 'source POST sent');
  // Docker then asks Docker Hub by itself.
  assert.equal((await get(undefined, '/v2/library/node/manifests/22')).status, 502);
  assert.equal((await lines(3))[0].why, why);
  // Nothing of this ends the process: a connection without a name, and one that is no web connection.
  for (const text of ['GET /file HTTP/1.0\r\n\r\n', 'hello\r\n\r\n', Buffer.from([22, 3, 1, 0, 2, 1, 0])]) {
    const socket = connect(port, '127.0.0.1').on('error', () => {});
    socket.resume().write(text);
    await once(socket, 'close');
  }
  assert.equal((await get(undefined, '/_ready')).body, 'ready');
});
