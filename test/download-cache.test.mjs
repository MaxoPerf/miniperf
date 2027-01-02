// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createServer, request} from 'node:http';
import {createServer as createSecureServer} from 'node:https';
import {connect, createServer as createTcpServer} from 'node:net';
import {connect as connectSecure} from 'node:tls';
import {mkdtemp, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const password = 'made-up-password', login = 'Basic ' + Buffer.from('ci:' + password).toString('base64');
const listen = async (t, server) => {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => { server.closeAllConnections?.(); server.close(); });
  return server.address().port;
};
/** forward.mjs with a proxy of this test. `seen` is what the proxy gets, and it answers with the port and the address. */
async function start(t, {status = 204, down = false, env = {}} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'download-cache-')), log = join(dir, 'log'), seen = [];
  const cert = join(dir, 'cert.pem'), key = join(dir, 'key.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert, '-days', '2', '-subj', '/CN=test',
    '-addext', 'subjectAltName=IP:127.0.0.1,DNS:repo.maven.apache.org,DNS:docker.mirror'], {stdio: 'ignore'});
  const tls = {key: await readFile(key), cert: await readFile(cert)};
  const answer = (req, res) => { seen.push(`${req.method} ${req.headers.host}${req.url}`); res.end('proxy'); };
  // Like nginx: takes the field in front of each connection, checks the pass in it, and answers the rest.
  const opened = async server => {
    const inner = await listen(t, server);
    return listen(t, createTcpServer(socket => socket.once('data', data => {
      const size = 16 + data.readUInt16BE(14), [hash, ends] = data.toString('latin1', 31, size).split(',');
      assert.equal(hash, createHash('md5').update(`${ends} ${password}`).digest('base64url'));
      assert.ok(ends > Date.now() / 1000 && ends < Date.now() / 1000 + 8 * 3600);
      const to = connect(inner, '127.0.0.1');
      to.write(data.subarray(size));
      socket.pipe(to).pipe(socket);
      for (const end of [socket, to]) end.on('error', () => {});
    }).on('error', () => {})));
  };
  const api = await listen(t, createSecureServer(tls, (req, res) => { seen.push(`certificate ${req.url.split('/').pop()}`); res.writeHead(req.headers.authorization === login ? status : 401).end(); }));
  const proxy = {host: '127.0.0.1', api: down ? 1 : api, https: await opened(createSecureServer(tls, answer)), http: await opened(createServer(answer))};
  const free = createServer().listen(0, '127.0.0.1');
  await once(free, 'listening');
  const {port} = free.address();
  await new Promise(done => free.close(done));
  const child = spawn(process.execPath, ['scripts/ci/cache/forward.mjs', log, '127.0.0.1', String(port)],
    {env: {...process.env, NODE_OPTIONS: '', CI_CACHE_AUTHORITY: cert, CI_CACHE_PROXY: JSON.stringify(proxy), CI_CACHE_PASSWORD: password, ...env}, stdio: 'inherit'});
  t.after(async () => { child.kill(); await once(child, 'close').catch(() => {}); await rm(dir, {recursive: true, force: true}); });
  const get = (host, path, {method = 'GET', body} = {}) => new Promise((done, fail) => request({host: '127.0.0.1', port, path, method, agent: false, headers: {host: host ?? `127.0.0.1:${port}`}}, async res => {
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
  for (let i = 0; i < 2; i++) assert.match(await secure(forward, 'plugins.never-listed.dev'), /proxy/);
  // The certificate is asked for once.
  assert.deepEqual(forward.seen, ['certificate plugins.never-listed.dev', 'GET plugins.never-listed.dev/', 'GET plugins.never-listed.dev/']);
  const [line] = await forward.lines(2);
  assert.deepEqual([line.host, line.via], ['plugins.never-listed.dev', 'proxy']);
  assert.ok(line.bytes > 0);
  assert.ok(!JSON.stringify(line).includes(password));
});

test('HTTP, Maven and Docker go through the proxy', async t => {
  const {get, seen, lines} = await start(t);
  for (const [host, path] of [['archive.ubuntu.com', '/ubuntu/dists/noble/Release'], ['repo.maven.apache.org', '/maven2/junit/junit-4.13.2.jar'], [undefined, '/v2/library/node/manifests/22']])
    assert.equal((await get(host, path)).body, 'proxy');
  assert.deepEqual(seen.filter(line => !line.startsWith('certificate')).map(line => line.replace(/:\d+/, '')), ['GET archive.ubuntu.com/ubuntu/dists/noble/Release',
    'GET repo.maven.apache.org/maven2/junit/junit-4.13.2.jar', 'GET 127.0.0.1/v2/library/node/manifests/22']);
  assert.deepEqual((await lines(3)).map(({host, via}) => [host, via]), [['archive.ubuntu.com', 'proxy'], ['repo.maven.apache.org', 'proxy'], ['docker.mirror', 'proxy']]);
});

test('a host of direct never reaches the proxy', async t => {
  const forward = await start(t);
  await assert.rejects(secure(forward, 'made-up.invalid'));
  await assert.rejects(forward.get('made-up.invalid', '/'));
  assert.equal(forward.seen.length, 0);
  assert.deepEqual((await forward.lines(2)).map(({via, why}) => [via, why]), [['source', 'listed'], ['source', 'listed']]);
});

test('a program that asks for a tunnel gets its source, without our certificate', async t => {
  const {port, seen, lines} = await start(t);
  const source = createTcpServer(socket => socket.on('error', () => {}).end('source'));
  source.listen(0, '0.0.0.0');
  await once(source, 'listening');
  t.after(() => source.close());
  const ask = async to => {
    const socket = connect(port, '127.0.0.1').setEncoding('utf8').on('error', () => {});
    let text = '';
    socket.on('data', chunk => { text += chunk; });
    socket.write(`CONNECT ${to} HTTP/1.1\r\n`);
    await new Promise(done => setTimeout(done, 50));
    // The name of the proxy, as some programs send it: it must not be taken for the host.
    socket.write(`Host: 127.0.0.1:${port}\r\n\r\n`);
    await once(socket, 'close');
    return text;
  };
  assert.equal(await ask(`127.0.0.2:${source.address().port}`), 'HTTP/1.1 200 Connection established\r\n\r\nsource');
  assert.equal(await ask('127.0.0.2:1'), '');
  assert.equal(seen.length, 0);
  assert.deepEqual((await lines(2)).map(({host, via, why, error}) => [host, via, why, error]), [['127.0.0.2', 'source', 'tunnel', undefined], ['127.0.0.2', 'source', 'tunnel', 'ECONNREFUSED']]);
});

for (const [name, options, why] of [
  ['the proxy refuses the login', {env: {CI_CACHE_PASSWORD: 'wrong'}}, 'proxy: 401'],
  ['the proxy has no certificate', {status: 502}, 'proxy: 502'],
  ['the proxy is down', {down: true}, 'proxy: ECONNREFUSED'],
  ['there is no password', {env: {CI_CACHE_PASSWORD: ''}}, 'no password'],
]) test(`a download comes from its source when ${name}`, async t => {
  const {get, port, lines} = await start(t, options);
  const source = createServer(async (req, res) => { let body = ''; for await (const chunk of req) body += chunk; res.end(`source ${req.method} ${body}`); });
  // Not 127.0.0.1, which stands for the Docker mirror.
  source.listen(0, '0.0.0.0');
  await once(source, 'listening');
  t.after(() => { source.closeAllConnections(); source.close(); });
  const host = `127.0.0.2:${source.address().port}`;
  assert.equal((await get(host, '/file')).body, 'source GET ');
  assert.equal((await get(host, '/file', {method: 'POST', body: 'sent'})).body, 'source POST sent');
  // Docker then asks Docker Hub by itself.
  await assert.rejects(get(undefined, '/v2/library/node/manifests/22'));
  assert.equal((await lines(3))[0].why, why);
  // Nothing of this ends the process: a connection without a name, and one that is no web connection.
  for (const text of ['GET /file HTTP/1.0\r\n\r\n', 'hello\r\n\r\n', Buffer.from([22, 3, 1, 0, 2, 1, 0])]) {
    const socket = connect(port, '127.0.0.1').on('error', () => {});
    socket.resume().write(text);
    await once(socket, 'close');
  }
  assert.equal((await get(undefined, '/_ready')).body, 'ready');
});
