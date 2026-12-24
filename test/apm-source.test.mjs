// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apmSource } from '../dist/services/apm-source.js';

const dd = { query: 'avg:a{service:x} by {host}.rollup(avg, 60)', 'api-key-env': 'MP_TEST_API', 'query-key-env': 'MP_TEST_QUERY' };
const nr = { query: 'SELECT percentile(duration, 95) FROM Transaction FACET host', 'account-id': '42', 'query-key-env': 'MP_TEST_QUERY' };
const dt = { query: 'builtin:x:avg', 'query-key-env': 'MP_TEST_QUERY' };
const dql = { query: 'timeseries v = avg(m)', 'query-key-env': 'MP_TEST_PLATFORM' };

function credentials(t) {
  const keys = { MP_TEST_API: 'ingest-key', MP_TEST_QUERY: 'query-key', MP_TEST_PLATFORM: 'dt0s16.private' };
  for (const [name, value] of Object.entries(keys)) {
    const previous = process.env[name];
    process.env[name] = value;
    t.after(() => { if (previous === undefined) delete process.env[name]; else process.env[name] = previous; });
  }
}

async function fixture(t, respond) {
  const calls = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = new URL(req.url, 'http://localhost');
    const call = { headers: req.headers, method: req.method, path: url.pathname, params: Object.fromEntries(url.searchParams), body: body && JSON.parse(body) };
    calls.push(call);
    const reply = respond(call, calls.length, res);
    if (reply !== undefined) res.end(JSON.stringify(reply));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  credentials(t);
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/';
  return { calls, poll: (kind, config, signal = AbortSignal.timeout(3000)) => apmSource(kind, { endpoint, ...config })(signal) };
}

test('Datadog scopes use the latest numeric observation per series, including zero', async t => {
  const { calls, poll } = await fixture(t, ({ params }) => {
    const now = Number(params.to) * 1000;
    return { status: 'ok', series: [
      { scope: 'host:web-1', expression: 'avg:a{host:web-1}', pointlist: [[now - 60000, 1.5], [now, null]] },
      { scope: 'host:web-2', pointlist: [[now, 0], [now - 60000, 99]] },
    ] };
  });
  await assert.rejects(poll('datadog', dd), /reducer/);
  for (const [reducer, expected] of [['min', 0], ['max', 1.5], ['mean', 0.75], ['sum', 1.5]]) {
    assert.equal(await poll('datadog', { ...dd, window: '2m', reducer }), expected);
  }
  const { headers, path, method, params } = calls[1];
  assert.equal(method, 'GET');
  assert.equal(path, '/api/v1/query');
  assert.equal(params.query, dd.query);
  assert.equal(params.to - params.from, 120);
  assert.equal(headers['dd-api-key'], 'ingest-key');
  assert.equal(headers['dd-application-key'], 'query-key');
});

test('New Relic adds one time window, groups repeated facets and reads percentile fields', async t => {
  const { calls, poll } = await fixture(t, () => {
    const now = Math.floor(Date.now() / 1000);
    const results = [
      { beginTimeSeconds: now - 61, facet: 'web-1', host: 'web-1', 'percentile.duration': { '95': 99 } },
      { beginTimeSeconds: now - 1, facet: 'web-1', host: 'web-1', 'percentile.duration': { '95': 0.2 } },
      { beginTimeSeconds: now - 1, facet: ['web-2', 500], host: 'web-2', code: 500, a: 1, b: 2 },
    ];
    return { data: { actor: { account: { nrql: { results } } } } };
  });
  assert.equal(await poll('new-relic', { ...nr, reducer: 'sum' }), 3.2);
  assert.equal(await poll('new-relic', { ...nr, query: nr.query + ' TIMESERIES 2 minutes', reducer: 'max' }), 2);
  const { method, path, body, headers } = calls[0];
  assert.equal(method, 'POST');
  assert.equal(path, '/graphql');
  assert.equal(headers['api-key'], 'query-key');
  assert.equal(body.variables.accountId, 42);
  assert.match(body.query, /nrql\(query: \$nrql\)/);
  assert.ok(body.variables.nrql.startsWith(nr.query));
  const [, from, to] = body.variables.nrql.match(/ SINCE (\d+) UNTIL (\d+) TIMESERIES 1 minute$/);
  assert.equal(to - from, 300000);
  assert.match(calls[1].body.variables.nrql, / TIMESERIES 2 minutes SINCE \d+ UNTIL \d+$/);
});

test('Dynatrace classic sends entity selectors once and consumes every page', async t => {
  const { calls, poll } = await fixture(t, ({ params }) => ({
    nextPageKey: params.nextPageKey ? null : 'a+b/c=',
    result: [{ metricId: 'm', data: [{ dimensionMap: { host: params.nextPageKey ? 'b' : 'a' }, timestamps: [Date.now() - 60000], values: [1] }] }],
  }));
  assert.equal(await poll('dynatrace', { ...dt, 'entity-selector': 'type(SERVICE)', reducer: 'sum' }), 2);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, '/api/v2/metrics/query');
  assert.equal(calls[0].params.to - calls[0].params.from, 300000);
  assert.equal(calls[0].params.metricSelector, dt.query);
  assert.equal(calls[0].params.resolution, '1m');
  assert.equal(calls[0].params.entitySelector, 'type(SERVICE)');
  assert.deepEqual(calls[1].params, { nextPageKey: 'a+b/c=' });
  for (const call of calls) assert.equal(call.headers.authorization, 'Api-Token query-key');
});

test('Dynatrace platform token selects DQL and polls with a safely encoded request token', async t => {
  const { calls, poll } = await fixture(t, (_, n, res) => {
    if (n === 1) {
      res.statusCode = 202;
      return { state: 'RUNNING', requestToken: 'a+b/c=' };
    }
    const timeframe = { start: new Date(Date.now() - 121000).toISOString() };
    return { state: 'SUCCEEDED', result: { records: [{ timeframe, interval: '60000000000', v: [1, null, '3'] }] } };
  });
  assert.equal(await poll('dynatrace', { ...dql, 'max-age': '1m' }), 3);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].path, '/platform/storage/query/v1/query:execute');
  assert.equal(calls[0].method, 'POST');
  const { query, defaultTimeframeStart, defaultTimeframeEnd, maxResultRecords } = calls[0].body;
  assert.equal(query, dql.query);
  assert.equal(Date.parse(defaultTimeframeEnd) - Date.parse(defaultTimeframeStart), 300000);
  assert.equal(maxResultRecords, 100);
  assert.equal(calls[1].method, 'GET');
  assert.equal(calls[1].path, '/platform/storage/query/v1/query:poll');
  assert.deepEqual(calls[1].params, { 'request-token': 'a+b/c=' });
  for (const call of calls) assert.equal(call.headers.authorization, 'Bearer dt0s16.private');
  await assert.rejects(poll('dynatrace', { ...dql, 'entity-selector': 'type(SERVICE)' }), /selector/i);
  await assert.rejects(poll('dynatrace', { ...dql, query: 'timeseries avg(m), from/**/:now()-1h' }), /window/i);
  assert.equal(calls.length, 2);
});

test('strict per-provider options reject unsafe endpoints, inline keys and ambiguous windows offline', () => {
  for (const extra of [
    { endpoint: 'http://example.org' }, { endpoint: 'https://secret@host' }, { endpoint: 'https://example.org?x' },
    { endpoint: 'https://example.org#fragment' }, { endpoint: 'http://localhost.attacker.invalid' },
    { site: 'datadoghq.com', endpoint: 'https://example.org' }, { site: 'invalid' }, { query: '' }, { query: null },
    { 'query-key-env': 'not-valid!' }, { 'api-key-env': undefined }, { reducer: 'last' }, { 'query-key': 'secret' },
    { window: '1ms' }, { window: '25h' }, { window: null }, { 'max-age': '0s' }, { 'max-age': '6m' }, { window: 'secret' },
  ]) assert.throws(() => apmSource('datadog', { ...dd, ...extra }), e => !e.message.includes('secret'));
  for (const extra of [{ 'account-id': 0 }, { 'account-id': 2147483648 }, { site: 'UK' }, { query: 'select x since 1 hour ago' }]) {
    assert.throws(() => apmSource('new-relic', { ...nr, ...extra }));
  }
  assert.throws(() => apmSource('dynatrace', dt));
  assert.throws(() => apmSource('other', dd));
  for (const [kind, opts] of [['dynatrace', { ...dt, site: 'abc12345' }], ['datadog', { ...dd, site: 'datadoghq.eu' }], ['new-relic', { ...nr, site: 'EU' }]]) {
    assert.equal(typeof apmSource(kind, opts), 'function');
  }
});

test('partial, malformed, missing, future or stale data cannot produce a passing scalar', async t => {
  const now = Date.now() - 1000;
  const good = { pointlist: [[now, 1]] };
  const page = { result: [{ data: [{ timestamps: [now], values: [1] }] }], nextPageKey: 'same' };
  const record = { timeframe: { start: new Date(now).toISOString() }, interval: '60000000000', v: [1] };
  const cases = [
    ['datadog', dd, { series: [] }, /empty|no data/i],
    ['datadog', dd, { series: [{ pointlist: [[now, null]] }] }, /empty|no data/i],
    ['datadog', dd, { series: [good, { pointlist: [[now, '1']] }] }, /invalid|malformed/i],
    ['datadog', dd, { series: [good, { pointlist: [[now - 301000, 2]] }] }, /stale/i],
    ['datadog', dd, { series: [{ pointlist: [[now + 60000, 2]] }] }, /future|invalid/i],
    ['datadog', { ...dd, 'max-age': '1m' }, { series: [{ pointlist: [[now - 61000, 2]] }] }, /stale/i],
    ['datadog', dd, { series: [good], status: 'error', error: 'query-key' }, /error|failed/i],
    ['datadog', dd, { series: [good], truncated: true }, /partial/i],
    ['new-relic', nr, { data: { actor: { account: { nrql: { results: [{ beginTimeSeconds: now / 1000, x: 1 }] } } } }, errors: [{ message: 'query-key' }] }, /error|failed/i],
    ['dynatrace', dt, { result: [{ data: [{ timestamps: [now, now], values: [1] }] }] }, /invalid|malformed/i],
    ['dynatrace', dt, page, /partial|pagination/i],
    ['dynatrace', dql, { state: 'SUCCEEDED', result: { records: [record], metadata: { grail: { notifications: [{ severity: 'WARNING', notificationType: 'API_RECORDS_LIMIT_ADDED' }] } } } }, /partial/i],
    ['dynatrace', dql, { state: 'FAILED', error: { message: 'query-key' } }, /error|failed/i],
    ['dynatrace', dql, { state: 'RUNNING' }, /invalid|malformed/i],
  ];
  let reply;
  const { poll } = await fixture(t, () => reply);
  for (const [kind, opts, response, pattern] of cases) {
    reply = response;
    await assert.rejects(poll(kind, { ...opts, reducer: 'max' }), error => {
      assert.doesNotMatch(error.message, /query-key|dt0s16|ingest-key/);
      assert.match(error.message, pattern);
      return true;
    });
  }
});

for (const [kind, opts] of [['dynatrace', dt], ['new-relic', nr], ['datadog', dd]]) {
  test(kind + ' refuses redirects and status errors without exposing credentials or retrying', async t => {
    const { calls, poll } = await fixture(t, (_, n, res) => {
      res.writeHead([302, 403, 429, 206][n - 1] ?? 500, { Location: '/private' });
      res.end('ingest-key query-key');
    });
    for (const code of [302, 403, 429, 206]) await assert.rejects(poll(kind, opts), e => e.message.includes(String(code)) && !e.message.includes('key'));
    assert.equal(calls.length, 4);
    delete process.env.MP_TEST_QUERY;
    await assert.rejects(poll(kind, opts), /credential/i);
    assert.equal(calls.length, 4);
  });
}

test('oversized streams, malformed JSON and cancellation cannot leak provider output', async t => {
  const controller = new AbortController();
  const { calls, poll } = await fixture(t, (_, n, res) => {
    if (n === 1) {
      res.write(' '.repeat(2 * 1024 * 1024));
      res.end('query-key');
    } else if (n === 2) res.end('query-key');
    else {
      res.write('{');
      controller.abort(new Error('query-key'));
    }
  });
  await assert.rejects(poll('datadog', dd), /large|size|limit/i);
  await assert.rejects(poll('datadog', dd), /malformed|invalid/i);
  for (let i = 0; i < 2; i++) {
    await assert.rejects(poll('datadog', dd, controller.signal), e => /cancel|abort/i.test(e.message) && !e.message.includes('query-key'));
  }
  assert.equal(calls.length, 3);
});

test('site routing matches provider hosts without making external requests', async t => {
  credentials(t);
  const targets = [];
  t.mock.method(globalThis, 'fetch', async url => {
    targets.push(new URL(url).origin);
    return new Response(null, { status: 403 });
  });
  for (const [kind, opts, expected] of [
    ['datadog', dd, 'https://api.datadoghq.com'],
    ['datadog', { ...dd, site: 'us5.datadoghq.com' }, 'https://api.us5.datadoghq.com'],
    ['new-relic', nr, 'https://api.newrelic.com'],
    ['new-relic', { ...nr, site: 'EU' }, 'https://api.eu.newrelic.com'],
    ['dynatrace', { ...dt, site: 'abc12345' }, 'https://abc12345.live.dynatrace.com'],
    ['dynatrace', { ...dql, site: 'abc12345' }, 'https://abc12345.apps.dynatrace.com'],
  ]) {
    await assert.rejects(apmSource(kind, opts)(AbortSignal.timeout(3000)), /403/);
    assert.equal(targets.pop(), expected);
  }
});

test('classic pagination cap rejects otherwise valid partial results', async t => {
  const { calls, poll } = await fixture(t, (_, n) => ({
    nextPageKey: String(n), result: [{ data: [{ timestamps: [Date.now() - 60000], values: [1] }] }],
  }));
  await assert.rejects(poll('dynatrace', { ...dt, reducer: 'sum' }), /pagination/i);
  assert.equal(calls.length, 20);
});

test('Dynatrace cancellation interrupts DQL polling before more calls', async t => {
  const controller = new AbortController();
  const { calls, poll } = await fixture(t, () => {
    setTimeout(() => controller.abort(), 20);
    return { state: 'NOT_STARTED', requestToken: 'secret' };
  });
  await assert.rejects(poll('dynatrace', dql, controller.signal), /cancel/i);
  assert.equal(calls.length, 1);
});

for (const [kind, opts] of [['dynatrace', dt], ['new-relic', nr], ['datadog', dd]]) {
  test(kind + ' closes interrupted streaming responses on deadline and never retries', async t => {
    let closed;
    const { calls, poll } = await fixture(t, (_, n, res) => {
      closed = once(res, 'close', { signal: AbortSignal.timeout(3000) });
      res.write('{"private":');
    });
    await assert.rejects(poll(kind, opts, AbortSignal.timeout(250)), /timed out/i);
    assert.equal(calls.length, 1);
    await closed;
  });
}

test('New Relic rejects oversized facet identities before expanding them across fields', async t => {
  const { poll } = await fixture(t, () => {
    const results = [{ beginTimeSeconds: Math.floor(Date.now() / 1000), facet: 'x'.repeat(65536), a: 2, b: 3 }];
    return { data: { actor: { account: { nrql: { results } } } } };
  });
  await assert.rejects(poll('new-relic', { ...nr, reducer: 'sum' }), /facet/i);
});

test('nested provider failures and invalid buckets cannot hide behind fresh values', async t => {
  const now = Math.floor(Date.now() / 1000) - 1;
  const old = now - 301;
  const pointlist = [[now * 1000, 1]];
  const bucket = { beginTimeSeconds: now, x: 1 };
  const series = { timestamps: [now * 1000], values: [1] };
  const record = { timeframe: { start: new Date(now * 1000).toISOString() }, interval: '60000000000', v: [1] };
  const graph = account => ({ data: { actor: { account } } });
  const platform = result => ({ state: 'SUCCEEDED', result: { records: [record], ...result } });
  let reply;
  const { poll } = await fixture(t, () => reply);
  for (const [label, kind, opts, response, pattern] of [
    ['series warning', 'datadog', dd, { series: [{ pointlist, warnings: ['query-key'] }] }, /partial/i],
    ['truncated series', 'datadog', dd, { series: [{ pointlist, is_truncated: true }] }, /partial/i],
    ['account error', 'new-relic', nr, graph({ error: 'query-key', nrql: { results: [bucket] } }), /error/i],
    ['reversed bucket', 'new-relic', nr, graph({ nrql: { results: [{ ...bucket, endTimeSeconds: now - 1 }] } }), /malformed/i],
    ['old column', 'new-relic', nr, graph({ nrql: { results: [bucket, { beginTimeSeconds: old, y: 2 }] } }), /stale/i],
    ['series error', 'dynatrace', dt, { result: [{ data: [{ ...series, error: 'query-key' }] }] }, /error/i],
    ['old series', 'dynatrace', dt, { result: [{ data: [series, { timestamps: [old * 1000], values: [2] }] }] }, /stale/i],
    ['Grail error', 'dynatrace', dql, platform({ metadata: { grail: { errors: ['dt0s16.private'] } } }), /error/i],
    ['hex interval', 'dynatrace', dql, platform({ records: [{ ...record, interval: '0x3d0900' }] }), /malformed/i],
    ['old record', 'dynatrace', dql, platform({ records: [record, { ...record, timeframe: { start: new Date(old * 1000).toISOString() } }] }), /stale/i],
  ]) {
    await t.test(label, async () => {
      reply = response;
      await assert.rejects(poll(kind, { ...opts, reducer: 'max' }), error => {
        assert.doesNotMatch(error.stack, /query-key|dt0s16|ingest-key/);
        assert.equal(error.cause, undefined);
        assert.match(error.message, pattern);
        return true;
      });
    });
  }
});

test('transport errors discard private URLs, headers and nested causes', async t => {
  credentials(t);
  t.mock.method(globalThis, 'fetch', async url => {
    throw new Error(String(url), { cause: new Error('query-key ingest-key dt0s16.private') });
  });
  for (const [kind, opts] of [['datadog', dd], ['new-relic', nr], ['dynatrace', dt], ['dynatrace', dql]]) {
    const read = apmSource(kind, { ...opts, endpoint: 'http://127.0.0.1/private-apm-path' });
    await assert.rejects(read(AbortSignal.timeout(3000)), error => {
      assert.equal(error.message, 'APM query failed');
      assert.doesNotMatch(error.stack, /private-apm-path|query-key|ingest-key|dt0s16/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
});
