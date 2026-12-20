// Independent sessions-collection provider, written only from the public protocol (the "Existing browser
// session protocol" in the MaxoPerf TASK-1963 SPEC). It shares no code with the MaxoPerf fleet and none
// with the SDK client. It is a conformance fixture, not a separately deployed third-party provider.
import {createServer} from 'node:http';
import {once} from 'node:events';

const NEXT = {pause: 'paused', takeover: 'takenOver', resume: 'running', close: 'closed'};
const FROM = {pause: ['running'], takeover: ['running', 'paused'], resume: ['paused', 'takenOver'], close: ['running', 'paused', 'takenOver']};
const send = (res, status, body) => {
  res.writeHead(status, {'content-type': 'application/json'});
  res.end(body === undefined ? '' : JSON.stringify(body));
};

/**
 * accounts: {token: accountId}. Sessions are added with add(); `versioned:false` omits version and lease.
 * `now` is injectable so lease expiry needs no sleeping. `processes` counts live fake browser processes.
 */
export async function startProvider({accounts, now = Date.now} = {}) {
  const sessions = new Map(); // id -> record + private owner fields
  const stopped = [];
  const stop = s => { if (!s.stopped) { s.stopped = true; stopped.push(s.id); } };
  // Expiry reaps the browser as well as hiding the record, so a lapsed lease can never leak a process.
  const reap = () => { for (const s of sessions.values()) if (s.lease !== undefined && s.lease <= now()) { s.expired = true; stop(s); } };
  const publicRow = s => ({
    id: s.id, runId: s.runId, browser: s.browser, state: s.state, protocols: s.protocols,
    ...(s.versioned && {version: s.version, leaseExpiresAt: s.lease}),
    actions: ['pause', 'takeover', 'resume', 'close'].filter(a => FROM[a].includes(s.state)),
  });

  const server = createServer(async (req, res) => {
    reap();
    const account = accounts[(req.headers.authorization ?? '').replace(/^Bearer /, '')];
    if (!account) return send(res, 401, {error: 'unauthorized'});
    const url = new URL(req.url, 'http://x');
    const parts = url.pathname.split('/').filter(Boolean);
    if (parts.shift() !== 'sessions') return send(res, 404, {error: 'not found'});
    if (req.method === 'GET' && parts.length === 0) {
      const runId = url.searchParams.get('runId');
      return send(res, 200, {sessions: [...sessions.values()]
        .filter(s => s.account === account && s.runId === runId && !s.expired && s.state !== 'closed').map(publicRow)});
    }
    if (req.method !== 'POST' || parts.length !== 2 || !NEXT[parts[1]]) return send(res, 404, {error: 'not found'});
    let raw = '';
    for await (const chunk of req) raw += chunk;
    let body;
    try { body = JSON.parse(raw); } catch { return send(res, 400, {error: 'bad request'}); }
    const s = sessions.get(parts[0]);
    // Another owner's, another run's and absent sessions are indistinguishable, and carry no data.
    if (!s || s.account !== account || s.runId !== body.runId) return send(res, 404, {error: 'not found'});
    if (s.expired) return send(res, 410, {error: 'expired'});
    if (s.versioned && body.version !== s.version) return send(res, 409, {error: 'stale version'});
    if (!FROM[parts[1]].includes(s.state)) return send(res, 409, {error: 'invalid transition'});
    s.state = NEXT[parts[1]];
    if (s.versioned) s.version++;
    if (s.state === 'closed') stop(s);
    return send(res, 200, publicRow(s));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: 'http://127.0.0.1:' + server.address().port + '/sessions',
    add: ({id, runId, account, browser = 'chromium', leaseMs = 600000, versioned = true, protocols = {playwright: true, cdp: true, webdriver: false}}) =>
      sessions.set(id, {id, runId, account, browser, protocols, versioned, state: 'running', version: 1, lease: versioned ? now() + leaseMs : undefined}),
    /** Browser processes still alive, after expiry reaping. */
    processes: () => { reap(); return [...sessions.values()].filter(s => !s.stopped).map(s => s.id); },
    stopped: () => stopped.slice(),
    close: () => new Promise(r => server.close(r)),
  };
}
