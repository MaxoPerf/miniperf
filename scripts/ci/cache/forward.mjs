#!/usr/bin/env node
/**
 * Every web connection of a CI machine ends here: start.mjs lets the machine send them, so no program needs a setting.
 * This process passes each one to our proxy, which opens it, stores files and serves them again. It is the only process
 * that knows the password. When the proxy does not answer, or without a password, the connection goes to its source.
 *
 *   HTTPS       passed on unread; only the name at its start is looked at
 *   HTTP        passed on request by request, as apt needs it
 *   GET /v2/…   Docker's mirror of Docker Hub, which is a service of its own next to the proxy
 *   GET /maven2/…  Maven Central for Java, which does not read the certificates of the machine
 *
 * Usage: node forward.mjs <log file> <address> <port>...   Each line of the log is one connection.
 * A port that is taken is fatal only when it is the first one.
 */
import {appendFileSync, readFileSync} from 'node:fs';
import {Resolver} from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net, {isIP} from 'node:net';
import tls from 'node:tls';
import {pipeline} from 'node:stream';

const {proxy: url, direct} = JSON.parse(readFileSync(new URL('config.json', import.meta.url), 'utf8'));
const proxy = new URL(process.env.CI_CACHE_URL || url);
const password = process.env.CI_CACHE_PASSWORD;
delete process.env.CI_CACHE_PASSWORD;
const login = 'Basic ' + Buffer.from('ci:' + password).toString('base64');
const [log, address, ...ports] = process.argv.slice(2);
const untouched = direct.map(({host}) => new RegExp(`^(?:${host})$`, 'i'));
const note = line => appendFileSync(log, JSON.stringify(line) + '\n');

// Asks the name server and never the hosts file, where start.mjs points the sources at this process on some machines.
const resolver = new Resolver({timeout: 3000, tries: 3});
const lookup = (host, options, done) => isIP(host) ? done(null, options.all ? [{address: host, family: 4}] : host, 4) : resolver.resolve4(host, (error, all = []) => {
  if (error) done(error);
  else if (options.all) done(null, all.map(address => ({address, family: 4})));
  else done(null, all[0], 4);
});

let failures = 0, pausedUntil = 0;
/** Why this host goes to its source, or undefined when the proxy gets it. */
const reason = host => untouched.some(rule => rule.test(host)) ? 'listed' : !password ? 'no password' : Date.now() < pausedUntil ? 'proxy unreachable' : undefined;
function failed(why) {
  if (why === 407) pausedUntil = Infinity;
  else if (++failures % 3 === 0) pausedUntil = Date.now() + 60_000;
}
/** A connection to a host through the proxy. */
const through = (host, port) => new Promise((done, fail) => {
  const socket = tls.connect({host: proxy.hostname, port: Number(proxy.port), servername: proxy.hostname, lookup, ALPNProtocols: ['http/1.1']});
  const give = why => { clearTimeout(timer); socket.destroy(); failed(why); fail(Error(`proxy: ${why}`)); };
  const timer = setTimeout(give, 10_000, 'no answer in time');
  let head = Buffer.alloc(0);
  const read = chunk => {
    head = Buffer.concat([head, chunk]);
    const end = head.indexOf('\r\n\r\n');
    if (end < 0) return;
    socket.off('data', read);
    socket.pause();
    const status = Number(/^HTTP\/1\.[01] (\d+)/.exec(head.toString('latin1'))?.[1]);
    if (status !== 200) return give(status);
    clearTimeout(timer);
    socket.off('error', broken);
    failures = 0;
    if (head.length > end + 4) socket.unshift(head.subarray(end + 4));
    done(socket);
  };
  const broken = error => give(error.code ?? error.message);
  socket.once('secureConnect', () => socket.write(`CONNECT ${host}:${port} HTTP/1.1\r\nHost: ${host}:${port}\r\nProxy-Authorization: ${login}\r\n\r\n`)).on('data', read).on('error', broken);
});
const source = (host, port) => new Promise((done, fail) => {
  const socket = net.connect({host, port, lookup, timeout: 20_000});
  socket.once('connect', () => { socket.setTimeout(0); done(socket); }).once('error', fail).once('timeout', () => socket.destroy(Error('no connection in time')));
});

/** The name in the first message of a TLS connection; undefined while it is not all here, '' when there is none. */
function serverName(data) {
  if (data.length < 5 || data.length < 5 + data.readUInt16BE(3)) return undefined;
  try {
    let at = 43;                                   // record 5, message 4, version 2, random 32
    at += 1 + data[at];                            // session
    at += 2 + data.readUInt16BE(at);               // ciphers
    at += 1 + data[at];                            // compression
    const end = at + 2 + data.readUInt16BE(at);
    for (at += 2; at < end; at += 4 + data.readUInt16BE(at + 2))
      if (data.readUInt16BE(at) === 0) return data.toString('latin1', at + 9, at + 9 + data.readUInt16BE(at + 7));
  } catch { /* cut short */ }
  return '';
}

async function secure(client, first, host) {
  const started = Date.now();
  let why = reason(host), via = why ? 'source' : 'proxy', upstream;
  if (!why) try { upstream = await through(host, 443); } catch (error) { why = error.message; via = 'source'; }
  try { upstream ??= await source(host, 443); } catch (error) { note({host, via, why, error: error.code ?? error.message}); client.destroy(); return; }
  let bytes = 0;
  upstream.on('data', chunk => { bytes += chunk.length; });
  upstream.write(first);
  client.pipe(upstream);
  upstream.pipe(client);
  for (const [one, other] of [[client, upstream], [upstream, client]]) one.on('error', () => other.destroy()).on('close', () => other.destroySoon());
  upstream.once('close', () => note({host, via, why, bytes, ms: Date.now() - started}));
}

const agents = {proxy: new https.Agent({keepAlive: true, lookup}), secure: new https.Agent({keepAlive: true, lookup}), source: new http.Agent({keepAlive: true, lookup})};
const send = (options, body) => new Promise((done, fail) => {
  const request = (options.agent === agents.source ? http : https).request({timeout: 60_000, ...options}, done);
  request.on('timeout', () => request.destroy(Error('no answer in time'))).on('error', fail);
  if (body) body.pipe(request); else request.end();
});
const web = http.createServer(async (request, reply) => {
  if (request.url === '/_ready') return reply.end('ready');
  const {host} = request.headers, path = request.url.replace(/^http:\/\/[^/]+/i, ''), {method} = request;
  const own = host === '127.0.0.1:' + request.socket.localPort, mirror = own && path.startsWith('/v2/'), maven = own && path.startsWith('/maven2/');
  const name = mirror ? 'docker' : maven ? 'repo.maven.apache.org' : own ? undefined : host?.replace(/:80$/, '');
  if (!name) return reply.writeHead(400).end();
  const headers = {...request.headers};
  delete headers.connection;
  const read = method === 'GET' || method === 'HEAD';
  let why = read ? reason(name) : method, via = 'proxy', response;
  if (!why) try {
    response = await send(mirror ? {host: proxy.hostname, port: process.env.CI_CACHE_URL ? proxy.port : 443, path, method, headers: {accept: headers.accept ?? '*/*', authorization: login}, agent: agents.proxy, servername: proxy.hostname}
      : {host: proxy.hostname, port: proxy.port, path: `${maven ? 'https' : 'http'}://${name}${path}`, method, headers: {...headers, 'proxy-authorization': login}, agent: agents.proxy, servername: proxy.hostname});
    if ([401, 407, 502, 503, 504].includes(response.statusCode)) { why = `proxy: ${response.statusCode}`; if (response.statusCode === 407) failed(407); response.resume(); response = undefined; }
  } catch (error) { why = `proxy: ${error.code ?? error.message}`; failed(why); }
  if (!response) {
    via = 'source';
    // Without an answer here Docker asks Docker Hub by itself.
    if (mirror) { note({host: name, via, why}); return reply.writeHead(502).end(); }
    const [hostname, port] = name.split(':');
    headers.host = name;
    try { response = await send(maven ? {host: name, path, method, headers, agent: agents.secure} : {host: hostname, port: port ?? 80, path, method, headers, agent: agents.source}, read ? undefined : request); }
    catch (error) { note({host: name, via, why, error: error.code ?? error.message}); return reply.writeHead(502).end('The source did not answer.'); }
  }
  const answer = {...response.headers};
  delete answer.connection;
  let bytes = 0;
  response.on('data', chunk => { bytes += chunk.length; });
  reply.writeHead(response.statusCode, answer);
  pipeline(response, reply, error => note({host: name, via, why, bytes, error: error?.code}));
});
web.requestTimeout = 0;
web.on('clientError', (error, socket) => socket.destroy());

const server = () => net.createServer({pauseOnConnect: false}, client => {
  let first = Buffer.alloc(0);
  const early = () => client.destroy();
  client.setNoDelay(true).on('error', early).setTimeout(30_000, early);
  const read = chunk => {
    first = Buffer.concat([first, chunk]);
    const host = first[0] === 22 ? serverName(first) : null;
    if (host === undefined) return;
    client.off('data', read).off('error', early).setTimeout(0);
    client.removeAllListeners('timeout');
    client.pause();
    if (host === null) { client.unshift(first); web.emit('connection', client); client.resume(); }
    else if (host) void secure(client, first, host);
    else { note({host: 'without a name', via: 'source', error: 'refused'}); client.destroy(); }
  };
  client.on('data', read);
});
// Every connection of the machine depends on this process.
process.on('uncaughtException', error => console.error(error));
ports.forEach((port, i) => server().on('error', error => { console.error(error); if (!i) process.exit(1); }).listen(Number(port), address));
