#!/usr/bin/env node
/**
 * Every web connection of a CI machine ends here: start.mjs lets the machine send them, so no program needs a setting.
 * This process reads only the name at the start of a connection, and passes it on as it is to our proxy, which opens it,
 * stores files and serves them again. When the proxy does not answer, or without the password, it goes to its source.
 *
 * Two programs come without encryption and leave with it: Maven, because Java does not read the certificates of the
 * machine, and Docker, which can keep images only as a mirror (http://127.0.0.1:<port>/v2/).
 *
 * A program that knows this process as its HTTP proxy, as a step of an image build does, may ask for a tunnel (CONNECT). It goes to
 * the source, because such a program does not trust our authority.
 *
 * Usage: node forward.mjs <log file> <address> <port>...   Each line of the log is one connection.
 */
import {createHash} from 'node:crypto';
import {Resolver} from 'node:dns';
import {appendFileSync, readFileSync} from 'node:fs';
import https from 'node:https';
import net, {isIP} from 'node:net';
import tls from 'node:tls';

const config = JSON.parse(readFileSync(new URL('config.json', import.meta.url), 'utf8'));
const proxy = process.env.CI_CACHE_PROXY ? JSON.parse(process.env.CI_CACHE_PROXY) : config.proxy;
const password = process.env.CI_CACHE_PASSWORD;
delete process.env.CI_CACHE_PASSWORD;
const [log, address, ...ports] = process.argv.slice(2);
const untouched = config.direct.map(({host}) => new RegExp(`^(?:${host})$`, 'i'));
const encrypt = new Set(['repo.maven.apache.org', 'docker.mirror']);
const ca = [...tls.rootCertificates, readFileSync(process.env.CI_CACHE_AUTHORITY ?? new URL('ca.crt', import.meta.url), 'utf8')];
const note = line => appendFileSync(log, JSON.stringify(line) + '\n');

// Asks the name server and never the hosts file, where start.mjs points the sources at this process on some machines.
const resolver = new Resolver({timeout: 3000, tries: 3});
const lookup = (host, options, done) => isIP(host) ? done(null, options.all ? [{address: host, family: 4}] : host, 4) : resolver.resolve4(host, (error, all = []) => {
  if (error) done(error);
  else if (options.all) done(null, all.map(address => ({address, family: 4})));
  else done(null, all[0], 4);
});
const dial = (host, port, wait) => new Promise((done, fail) => {
  const socket = net.connect({host, port, lookup, noDelay: true}), timer = setTimeout(() => socket.destroy(Error('no answer in time')), wait);
  socket.once('connect', () => { clearTimeout(timer); socket.off('error', fail); done(socket); }).once('error', error => { clearTimeout(timer); fail(error); });
});

let pausedUntil = 0, failures = 0;
const certificates = new Map();
/** Asks the proxy for the certificate of a host, once a minute. This also tells whether it is there and takes the password. */
function certificate(host) {
  if (certificates.has(host)) return certificates.get(host);
  setTimeout(() => certificates.delete(host), 60_000).unref();
  certificates.set(host, new Promise((done, fail) => {
    https.get({host: proxy.host, port: proxy.api, path: `/_certificate/${host}`, auth: 'ci:' + password, servername: proxy.name ?? proxy.host, ca, lookup, timeout: 10_000}, answer => {
      answer.resume();
      if (answer.statusCode === 401) pausedUntil = Infinity;
      if (answer.statusCode === 204) done(); else fail(Error(String(answer.statusCode)));
    }).on('timeout', function () { this.destroy(Error('no answer in time')); }).on('error', fail);
  }).catch(error => { certificates.delete(host); throw error; }));
  return certificates.get(host);
}
/** The field in front of a connection to the proxy: version 2 of the PROXY protocol with our pass as an extra value. */
function pass() {
  const ends = Math.floor(Date.now() / 1000) + 6 * 3600;
  const value = Buffer.from(createHash('md5').update(`${ends} ${password}`).digest('base64url') + ',' + ends);
  const head = Buffer.from('0d0a0d0a000d0a515549540a2111' + '0000' + '7f0000017f000001' + '00010001' + 'ea0000', 'hex');
  head.writeUInt16BE(15 + value.length, 14);
  head.writeUInt16BE(value.length, 29);
  return Buffer.concat([head, value]);
}

/** Why this host goes to its source, or undefined when the proxy gets it. */
const reason = host => untouched.some(rule => rule.test(host)) ? 'listed' : !password ? 'no password' : Date.now() < pausedUntil ? 'proxy unreachable' : !/^[a-z0-9.-]+$/.test(host) ? 'no host name' : undefined;
const source = (host, port, why) => dial(host, port, 20_000).then(socket => ({socket, via: 'source', why}), error => ({via: 'source', why, error: error.code ?? error.message}));
async function open(host, port) {
  let why = reason(host);
  if (!why) try {
    await certificate(host);
    const socket = await dial(proxy.host, port === 443 ? proxy.https : proxy.http, 10_000);
    socket.write(pass());
    failures = 0;
    return {socket, via: 'proxy'};
  } catch (error) {
    why = `proxy: ${error.code ?? error.message}`;
    if (++failures % 3 === 0) pausedUntil = Math.max(pausedUntil, Date.now() + 60_000);
  }
  // There is no docker.mirror: Docker asks Docker Hub by itself when it gets no answer here.
  return source(host, port, why);
}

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
      if (data.readUInt16BE(at) === 0) return data.toString('latin1', at + 9, at + 9 + data.readUInt16BE(at + 7)).toLowerCase();
  } catch { /* cut short */ }
  return '';
}
/** The same for a connection without encryption. */
function hostHeader(data) {
  const text = data.toString('latin1'), tunnel = /^CONNECT ([^\s:]+):(\d+) /.exec(text);
  if (tunnel) return text.includes('\r\n\r\n') || text.length > 65536 ? {host: tunnel[1].toLowerCase(), port: Number(tunnel[2]), tunnel: true} : undefined;
  const found = /\r\nhost: *([^\r\n:]*)(?::(\d+))?\r\n/i.exec(text);
  return found ? {host: found[1] === '127.0.0.1' ? 'docker.mirror' : found[1].toLowerCase(), port: Number(found[2] ?? 80)} : text.includes('\r\n\r\n') || text.length > 65536 ? {host: ''} : undefined;
}

async function forward(client, first, {host, port, tunnel}) {
  const started = Date.now(), plain = port !== 443, wrap = !tunnel && plain && encrypt.has(host);
  let {socket: upstream, via, why, error} = tunnel ? await source(host, port, 'tunnel') : await open(host, wrap ? 443 : port);
  if (!upstream) { note({host, via, why, error}); return client.destroy(); }
  if (wrap) upstream = tls.connect({socket: upstream, servername: host, ca});
  let bytes = 0;
  upstream.on('data', chunk => { bytes += chunk.length; }).on('error', failed => { error = failed.code ?? failed.message; });
  if (tunnel) client.write('HTTP/1.1 200 Connection established\r\n\r\n');
  else upstream.write(first);
  client.pipe(upstream);
  upstream.pipe(client);
  client.on('error', () => {}).on('close', () => upstream.destroy());
  upstream.on('close', () => { client.destroySoon(); note({host, via, why, bytes, error, ms: Date.now() - started}); });
}

const server = () => net.createServer(client => {
  let first = Buffer.alloc(0);
  const early = () => client.destroy();
  client.setNoDelay(true).on('error', early).setTimeout(30_000, early);
  const read = chunk => {
    first = Buffer.concat([first, chunk]);
    if (first.toString('latin1', 0, 12) === 'GET /_ready ') return client.end('HTTP/1.1 200 OK\r\nContent-Length: 5\r\nConnection: close\r\n\r\nready');
    const name = first[0] === 22 ? serverName(first) : undefined, to = first[0] === 22 ? name !== undefined && {host: name, port: 443} : hostHeader(first);
    if (!to) return;
    client.off('data', read).off('error', early).setTimeout(0);
    client.removeAllListeners('timeout');
    client.pause().on('error', () => {});
    if (to.host) void forward(client, first, to);
    else { note({host: 'without a name', via: 'source', error: 'refused'}); client.destroy(); }
  };
  client.on('data', read);
});
// Every connection of the machine depends on this process.
process.on('uncaughtException', error => console.error(error));
for (const port of ports) server().on('error', error => { console.error(error); process.exit(1); }).listen(Number(port), address);
