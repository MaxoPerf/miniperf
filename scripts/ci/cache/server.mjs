#!/usr/bin/env node
/**
 * Every download of a CI machine goes through this process. It asks our download cache first and the source second, so a
 * job never depends on the cache. It listens on 127.0.0.1 only and is the one process that knows the password.
 *
 *   GET /<source host>/<path>   tools with a setting for a mirror: curl, pip, Maven, NuGet
 *   GET http://<host>/<path>    apt, which uses this process as its proxy
 *   Host: <source host>         Node programs, sent here by preload.cjs
 *   GET /v2/...                 Docker; when the cache fails, Docker itself asks Docker Hub
 *
 * Usage: node server.mjs <log file>. Each line of the log is one download.
 */
import {appendFileSync, readFileSync} from 'node:fs';
import {Resolver} from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import {pipeline} from 'node:stream';

const {url, files, ...sources} = JSON.parse(readFileSync(new URL('sources.json', import.meta.url), 'utf8'));
const port = Number(process.env.CI_CACHE_PORT) || sources.port;
const cache = new URL(process.env.CI_CACHE_URL || url);
const password = process.env.CI_CACHE_PASSWORD;
delete process.env.CI_CACHE_PASSWORD;
const log = process.argv[2];
const listed = new RegExp(files.map(file => `^(?:${file})`).join('|'));
const origin = `http://127.0.0.1:${port}`;
const secure = cache.protocol === 'https:' ? https : http;

// start.mjs closes the names of the sources on this machine, so this process asks the name server itself and not the system.
// The one that systemd puts in between would answer from the same closed list.
const sleep = ms => new Promise(done => setTimeout(done, ms));
const resolver = new Resolver({timeout: 3000, tries: 3});
try { resolver.setServers([...readFileSync('/run/systemd/resolve/resolv.conf', 'utf8').matchAll(/^nameserver (\S+)$/gm)].map(([, address]) => address)); } catch { /* not systemd */ }
const lookup = (host, options, done) => resolver.resolve4(host, (error, all = []) => {
  if (error) done(error);
  else if (options.all) done(null, all.map(address => ({address, family: 4})));
  else done(null, all[0], 4);
});
const agents = {'http:': new http.Agent({keepAlive: true, lookup}), 'https:': new https.Agent({keepAlive: true, lookup})};
// Every source gets connections of its own. The answers for a source that is down come late, and the others must not wait for them.
const cacheAgents = {};
const cacheAgent = host => cacheAgents[host] ??= new secure.Agent({keepAlive: true, maxSockets: 16});

/** Sends one request and resolves with the answer once its headers are here. */
function send(target, options, body) {
  return new Promise((done, fail) => {
    const request = (target.protocol === 'https:' ? https : http).request(target, options, done);
    const timer = setTimeout(() => request.destroy(new Error('no answer in time')), options.limit);
    // A machine that is down does not refuse a connection, it just never answers.
    request.on('socket', socket => {
      if (!socket.connecting) return;
      const connect = setTimeout(() => request.destroy(new Error('no connection in time')), 6000);
      socket.once('connect', () => clearTimeout(connect)).once('close', () => clearTimeout(connect));
    });
    request.on('response', () => clearTimeout(timer)).on('error', error => { clearTimeout(timer); fail(error); });
    if (body) body.pipe(request); else request.end();
  });
}

// Several requests fail at once when a burst of machines starts. Only a cache that answers nothing for a while is down.
let failures = 0, pausedUntil = 0, answered = 0;
const failed = () => { if (++failures >= 3 && Date.now() - answered > 15_000) pausedUntil = Date.now() + 60_000; };
// A file that the cache did not send, or did not finish, comes from its source when the program asks again.
const broken = new Set();
let brokeOff = 0;
function broke(file) {
  if (broken.has(file)) return;
  broken.add(file);
  if (++brokeOff % 3 === 0) pausedUntil = Date.now() + 600_000;
}
/** The answer of our cache, or the reason why the source has to answer. */
async function fromCache(host, path, headers, limit) {
  if (!password) return 'no password';
  if (broken.has(path)) return 'the cache broke it off';
  if (Date.now() < pausedUntil) return 'cache unreachable';
  const own = {authorization: 'Basic ' + Buffer.from('ci:' + password).toString('base64')};
  for (const name of ['accept', 'range']) if (headers[name]) own[name] = headers[name];
  try {
    const response = await send(new URL(path, cache), {headers: own, agent: cacheAgent(host), limit});
    failures = 0;
    answered = Date.now();
    if ([200, 206, 416].includes(response.statusCode)) return response;
    response.resume();
    if (response.statusCode === 401) pausedUntil = Infinity;
    return `cache answered ${response.statusCode}`;
  } catch (error) {
    failed();
    broken.add(path);
    return `cache failed: ${error.code ?? error.message}`;
  }
}

/** Follows redirects here, because the client could not reach the next host by itself. */
async function fromSource(target, request, body) {
  const headers = {...request.headers, host: target.host};
  delete headers.connection;
  delete headers['proxy-connection'];
  for (let hop = 0;; hop++) {
    const response = await send(target, {method: request.method, headers, agent: agents[target.protocol], limit: 60_000}, hop ? undefined : body);
    if (body || hop === 5 || ![301, 302, 303, 307, 308].includes(response.statusCode) || !response.headers.location) return response;
    response.resume();
    const next = new URL(response.headers.location, target);
    if (next.origin !== target.origin) { delete headers.authorization; delete headers.cookie; }
    target = next;
    headers.host = next.host;
  }
}

const server = http.createServer(async (request, reply) => {
  const started = Date.now();
  let host, path = request.url, scheme = 'https:', mirror = false;
  if (path === '/_ready') return reply.end('ready');
  if (/^http:\/\//i.test(path) && URL.canParse(path)) { const full = new URL(path); host = full.host; path = full.pathname + full.search; scheme = 'http:'; }
  else if (request.headers.host !== `127.0.0.1:${port}`) host = request.headers.host?.replace(/:443$/, '');
  else if (path.startsWith('/v2/')) host = 'docker';
  else { mirror = true; [, host, path] = /^\/([^/]+)(\/.*)$/.exec(path) ?? []; }
  // GitHub's machines name the nearest mirror of Ubuntu. They all hold the same files.
  host = host?.replace(/^.+\.(archive|ports)\.ubuntu\.com$/, '$1.ubuntu.com');
  if (!host) { reply.writeHead(404).end(); return; }

  const read = request.method === 'GET' || request.method === 'HEAD';
  // The setup actions send the token of the job for files that everybody can read. The cache never gets that token.
  const own = (request.headers.authorization || request.headers.cookie) && !/^(github|raw\.githubusercontent)\.com\/actions\//.test(host + path);
  const file = host === 'docker' ? path : `/${host}${path}`;
  let response, why = !read ? request.method : own ? 'own login' : host !== 'docker' && !listed.test(host + path) ? 'not listed' : undefined, via = 'source';
  if (why === undefined) {
    // A cache that has to fetch a large file first sends its headers late.
    const answer = await fromCache(host, file, request.headers, 45_000);
    if (typeof answer === 'string') why = answer; else { response = answer; via = 'cache'; }
  }
  const line = {host, path: path.split('?')[0], via, why};
  const write = extra => appendFileSync(log, JSON.stringify({...line, ...extra, ms: Date.now() - started}) + '\n');
  try {
    if (host === 'docker' && !response) { reply.writeHead(502).end(); write({status: 502, bytes: 0}); return; }
    if (!response) {
      // Answers with addresses in them are changed below, and that needs plain text.
      if (mirror) request.headers['accept-encoding'] = 'identity';
      // GitHub's machines lose their network for up to a minute now and then.
      for (const wait of read ? [5, 10, 20, 0] : [0]) {
        try { response = await fromSource(new URL(`${scheme}//${host}${path}`), request, read ? undefined : request); break; }
        catch (error) { if (!wait || error.code === 'ENOTFOUND' || reply.destroyed) throw error; await sleep(wait * 1000); }
      }
    }
  } catch (error) {
    write({status: 0, bytes: 0, error: error.code ?? error.message});
    reply.writeHead(502, {'content-type': 'text/plain'}).end('The source did not answer.');
    return;
  }
  const headers = {...response.headers};
  delete headers.connection;
  delete headers['keep-alive'];
  let bytes = 0, latest = Date.now();
  response.on('data', chunk => { bytes += chunk.length; latest = Date.now(); });
  // When the program itself goes away, its side is closed first.
  response.once('error', () => { if (via === 'cache' && !reply.destroyed) broke(file); });
  // Ends an answer that stalls. Every tool then asks again.
  const watch = setInterval(() => {
    if (Date.now() - latest < 30_000) return;
    response.destroy(new Error('stalled'));
  }, 5000);
  response.once('close', () => {
    clearInterval(watch);
    // Pip gives up after 15 seconds, before the timer above.
    if (via === 'cache' && !response.complete && Date.now() - latest > 5000) broke(file);
  });
  const end = error => write({status: response.statusCode, bytes, hit: response.headers['x-cache'], error: error && (error.code ?? error.message)});
  // An index of PyPI or NuGet names its files with full addresses. They have to lead back here.
  if (mirror && request.method === 'GET' && /^(pypi\.org\/simple\/|api\.nuget\.org\/v3\/|api\.nuget\.org\/v3-registration)/.test(host + path) && /json|html/.test(headers['content-type'])) {
    try {
      let text = '';
      for await (const chunk of response.setEncoding('utf8')) text += chunk;
      // NuGet accepts this one address only over https. The lock files of the projects check the packages.
      if (path === '/v3/index.json') { const index = JSON.parse(text); index.resources = index.resources.filter(entry => !entry['@type'].startsWith('RepositorySignatures')); text = JSON.stringify(index); }
      delete headers['content-length'];
      delete headers['transfer-encoding'];
      reply.writeHead(response.statusCode, headers).end(text.replace(/https:\/\/(files\.pythonhosted\.org|api\.nuget\.org)\//g, `${origin}/$1/`));
      end();
    } catch (error) { end(error); reply.destroy(); }
    return;
  }
  reply.writeHead(response.statusCode, headers);
  pipeline(response, reply, end);
});
server.requestTimeout = 0;
server.keepAliveTimeout = 60_000;
server.on('clientError', (error, socket) => socket.destroy());
server.listen(port, '127.0.0.1');
