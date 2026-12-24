// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { prometheusSource } from '../dist/services/prometheus-source.js';
import { compileConfig } from '../dist/config.js';
import { createMonitoringService } from '../dist/services/monitoring.js';

const query = 'queue_lag_seconds{queue="restricted & priority+"}';
const now = () => Math.floor(Date.now() / 1000);
const vector = (...values) => ({
  status: 'success',
  data: {
    resultType: 'vector',
    result: values.map((value, i) => ({ metric: { queue: String(i) }, value: [now(), value] })),
  },
});
const signal = () => AbortSignal.timeout(3000);

async function fixture(t, respond) {
  const calls = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    calls.push({ url, headers: req.headers, method: req.method });
    res.setHeader('content-type', 'application/json');
    const data = respond(res, url);
    if (data !== undefined) res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { endpoint: 'http://127.0.0.1:' + server.address().port, calls };
}

test('Prometheus preserves labels in the query and returns seconds without rounding at 1s', async (t) => {
  const data = ['0', '0.999', '1', '1.001'];
  const { endpoint, calls } = await fixture(t, () => vector(data.shift()));
  const poll = prometheusSource('prometheus', { endpoint, query });
  assert.equal(calls.length, 0);
  for (const value of [0, 0.999, 1, 1.001]) assert.equal(await poll(signal()), value);
  assert.equal(calls.length, 4);
  for (const { url, method, headers } of calls) {
    assert.equal(method, 'GET');
    assert.equal(url.pathname, '/api/v1/query');
    assert.deepEqual(url.searchParams.getAll('query'), [query]);
    assert.equal(headers.authorization, undefined);
    assert.equal(headers['x-scope-orgid'], undefined);
  }
});

test('Mimir isolates tenants, resolves a rotated token at poll time and requires explicit series reduction', async (t) => {
  const { endpoint, calls } = await fixture(t, () => vector('1.5', '2.5'));
  const name = 'MP_MIMIR_FIXTURE_' + process.pid;
  t.after(() => {
    delete process.env[name];
  });
  const options = { endpoint, query, tenant: 'project-A', 'token-env': name };
  const maximum = prometheusSource('mimir', { ...options, reducer: 'max' });
  await assert.rejects(maximum(signal()), /credential/);
  assert.equal(calls.length, 0);
  process.env[name] = 'first-credential';
  assert.equal(await maximum(signal()), 2.5);
  process.env[name] = 'second-credential';
  assert.equal(await maximum(signal()), 2.5);
  assert.equal(calls[0].headers.authorization, 'Bearer first-credential');
  assert.equal(calls[1].headers.authorization, 'Bearer second-credential');
  for (const { url, headers } of calls) {
    assert.equal(url.pathname, '/prometheus/api/v1/query');
    assert.equal(headers['x-scope-orgid'], 'project-A');
  }
  await assert.rejects(prometheusSource('mimir', options)(signal()), /reducer/);
  for (const [reducer, expected] of Object.entries({ min: 1.5, mean: 2, sum: 4 })) {
    assert.equal(await prometheusSource('mimir', { ...options, reducer })(signal()), expected);
  }
});

test('Loki accepts metric LogQL and refuses to publish a stream of log lines', async (t) => {
  const query = 'sum(rate({job="books"} |= "error" [2m]))';
  let response = vector('3e-2');
  const { endpoint, calls } = await fixture(t, () => response);
  const poll = prometheusSource('loki', { endpoint, query, tenant: 'bookstore' });
  assert.equal(await poll(signal()), 0.03);
  assert.equal(calls[0].url.pathname, '/loki/api/v1/query');
  assert.equal(calls[0].headers['x-scope-orgid'], 'bookstore');
  assert.equal(calls[0].url.searchParams.get('query'), query);
  response = {
    status: 'success',
    data: {
      resultType: 'streams',
      result: [{ stream: { job: 'books' }, values: [[String(Date.now() * 1e6), 'sensitive content']] }],
    },
  };
  await assert.rejects(poll(signal()), /numeric/);
});

test('A complete matrix reduces only the latest point in each series and rejects partial grids', async (t) => {
  let partial = false;
  const { endpoint, calls } = await fixture(t, (res, url) => {
    const end = Number(url.searchParams.get('end'));
    const values = [
      [end - 10, '42'],
      [end - 5, '2'],
      [end, '1'],
    ];
    if (partial) values.splice(1, 1);
    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          { metric: { queue: 'a' }, values },
          {
            metric: { queue: 'b' },
            values: [
              [end - 10, '17'],
              [end - 5, '4'],
              [end, '3'],
            ],
          },
        ],
      },
    };
  });
  const poll = prometheusSource('mimir', {
    endpoint: endpoint + '/gateway/prometheus/',
    query,
    range: '10s',
    step: '5s',
    reducer: 'max',
  });
  assert.equal(await poll(signal()), 3);
  const { url } = calls[0];
  assert.equal(url.pathname, '/gateway/prometheus/api/v1/query_range');
  assert.equal(url.searchParams.get('step'), '5');
  assert.equal(Number(url.searchParams.get('end')) - Number(url.searchParams.get('start')), 10);
  partial = true;
  await assert.rejects(poll(signal()), /partial/);
});

test('Prometheus scalar from an explicit route, empty, stale, future, malformed, duplicate and partial data', async (t) => {
  let data;
  const { endpoint, calls } = await fixture(t, () => data);
  const poll = prometheusSource('prometheus', {
    endpoint: endpoint + '/proxy/api/v1/query',
    query,
    'max-age': '10s',
    reducer: 'max',
  });
  const scalar = (offset, value) => ({
    status: 'success',
    data: { resultType: 'scalar', result: [now() + offset, value] },
  });
  data = scalar(-1, '-0.1');
  assert.equal(await poll(signal()), -0.1);
  assert.equal(calls[0].url.pathname, '/proxy/api/v1/query');
  const duplicate = vector('1', '2');
  duplicate.data.result[1].metric = { queue: '0' };
  for (const [payload, reason] of [
    [vector(), /empty/],
    [scalar(-12, '0'), /stale/],
    [scalar(60, '1'), /future/],
    [duplicate, /duplicate/],
    [vector('NaN'), /invalid/i],
    [vector('+Inf'), /invalid/i],
    [vector(''), /invalid/i],
    [vector(null), /invalid/i],
    [vector('1', '0xff'), /invalid/i],
    [{ ...vector('1'), warnings: ['restricted'] }, /partial/],
    [{ ...vector('1'), isPartial: true }, /partial/],
    [{ ...vector('0'), errors: ['restricted'] }, /partial/],
    [{ status: 'error', error: 'restricted' }, /query failed/],
    [vector(...Array(1001).fill('1')), /limit/],
  ]) {
    data = payload;
    await assert.rejects(poll(signal()), reason);
  }
});

test('reject invalid options before sending or disclosing configuration values', () => {
  const base = { endpoint: 'https://example.test', query };
  for (const patch of [
    { unknown: 'restricted' },
    { endpoint: 'https://token@private/' },
    { endpoint: 'https://example.test?a=b' },
    { endpoint: 'https://example.test#x' },
    { endpoint: 'http://example.test' },
    { endpoint: 'http://localhost.example.test' },
    { endpoint: 'https://[' },
    { query: '' },
    { query: 12 },
    { query: 'a'.repeat(8193) },
    { tenant: 'a|b' },
    { tenant: 'a\r\nb' },
    { tenant: '..' },
    { 'token-env': 'bad-name' },
    { reducer: 'first' },
    { 'max-age': 'restricted' },
    { 'max-age': 0 },
    { step: '5s' },
    { range: '5s' },
    { range: '1m', step: 0 },
    { range: '30s', step: '7s' },
    { range: '1h', step: '1s' },
  ])
    assert.throws(
      () => prometheusSource('mimir', { ...base, ...patch }),
      (e) => !e.message.includes('restricted'),
    );
  assert.throws(() => prometheusSource('loki2', base));
  assert.doesNotThrow(() => prometheusSource('prometheus', { endpoint: 'http://[::1]:9090', query }));
});

test('HTTP errors, redirects and oversized streamed output fail without exposing response or query data', async (t) => {
  let code;
  const { endpoint, calls } = await fixture(t, (res) => {
    res.statusCode = code;
    if (code === 302) res.setHeader('location', '/redirect');
    if (code === 200) {
      res.write('restricted'.repeat(70000));
      res.end('restricted'.repeat(70000));
    } else res.end('restricted');
  });
  const poll = prometheusSource('prometheus', { endpoint, query });
  for (code of [401, 429, 302, 206, 200]) {
    await assert.rejects(poll(signal()), (error) => {
      assert.doesNotMatch(error.message, /restricted|127\.0\.0\.1/);
      assert.match(error.message, code === 200 ? /limit/ : new RegExp(String(code)));
      return true;
    });
  }
  assert.equal(calls.length, 5);
});

test('cancellation stops a pending body read and does not retry', { timeout: 5000 }, async (t) => {
  const controller = new AbortController();
  const closed = Promise.withResolvers();
  const { endpoint, calls } = await fixture(t, (res) => {
    res.once('close', closed.resolve);
    res.write('{"status":"success"');
    setTimeout(() => controller.abort(), 25);
  });
  const poll = prometheusSource('loki', { endpoint, query });
  await assert.rejects(poll(controller.signal), { name: 'AbortError' });
  await closed.promise;
  await assert.rejects(poll(controller.signal), { name: 'AbortError' });
  assert.equal(calls.length, 1);
});

test('YAML compiler normalizes both spellings and rejects ambiguous bindings before any query', async (t) => {
  const { endpoint, calls } = await fixture(t, () => vector('0.999'));
  const name = 'MP_PROM_FIXTURE_' + process.pid;
  const compile = async (kind, options) =>
    compileConfig(['watch.yaml'], {
      readSource: async () => ({
        path: 'watch.yaml',
        content: `services:
  - module: monitoring
    ${kind}:
      - endpoint: ${endpoint}
        label: worker
        metric: lag
        unit: seconds
        query: '${query}'
        ${options}`,
      }),
    });
  t.after(() => {
    delete process.env[name];
  });
  process.env[name] = 'fixture-credential';
  for (const kind of ['prometheus', 'mimir', 'loki']) {
    const camel = await compile(kind, `tokenEnv: ${name}\n        maxAge: 15s`);
    const kebab = await compile(kind, `token-env: ${name}\n        max-age: 15s`);
    const config = camel.merged.services[0][kind][0];
    assert.deepEqual(config, kebab.merged.services[0][kind][0]);
    assert.deepEqual(config, {
      endpoint,
      query,
      label: 'worker',
      metric: 'lag',
      unit: 'seconds',
      'token-env': name,
      'max-age': '15s',
    });
    const before = calls.length;
    await assert.rejects(compile(kind, `tokenEnv: ${name}\n        token-env: ${name}`));
    const samples = [];
    const options = { artifactsDir: process.cwd(), onMonitoring: (row) => samples.push(row) };
    const service = camel.merged.services[0];
    assert.throws(() => createMonitoringService(service, options), /allow-monitor/);
    const client = createMonitoringService(service, { ...options, monitorPermissions: [kind] });
    const context = { signal: signal(), reportFailure: assert.fail };
    await client.prepare(context);
    try {
      assert.equal(calls.length, before);
      await client.startup(context);
      assert.equal(calls.length, before + 1);
      assert.equal(calls.at(-1).headers.authorization, 'Bearer fixture-credential');
      assert.deepEqual(
        samples.map(({ source, metric, value, unit }) => [source, metric, value, unit]),
        [['worker', 'lag', 0.999, 'seconds']],
      );
    } finally {
      await client.shutdown(context);
    }
  }
});

test('Loki range sends nanosecond bounds and accepts metric samples in seconds', async (t) => {
  const { endpoint, calls } = await fixture(t, (_, url) => {
    const end = Number(url.searchParams.get('end')) / 1e9;
    return {
      status: 'success',
      data: {
        resultType: 'matrix',
        result: [
          {
            metric: { job: 'worker' },
            values: [
              [end - 5, '0'],
              [end, '3'],
            ],
          },
        ],
      },
    };
  });
  const poll = prometheusSource('loki', {
    endpoint,
    query: 'sum(count_over_time({job="worker"}[1m]))',
    range: '5s',
    step: '5s',
  });
  assert.equal(await poll(signal()), 3);
  assert.equal(calls[0].url.pathname, '/loki/api/v1/query_range');
  assert.match(calls[0].url.searchParams.get('end'), /^\d{10}0{9}$/);
  assert.match(calls[0].url.searchParams.get('start'), /^\d{10}0{9}$/);
});

test('reject ambiguous endpoint authority and redact caller abort reasons and malformed upstream content', async (t) => {
  for (const endpoint of ['https://@example.test', 'http:///localhost', 'https:///example.test']) {
    assert.throws(() => prometheusSource('prometheus', { endpoint, query }), /endpoint/);
  }
  const { endpoint, calls } = await fixture(t, (res) => {
    res.end('restricted-private-query-body');
  });
  const poll = prometheusSource('prometheus', { endpoint, query });
  await assert.rejects(poll(AbortSignal.abort(new Error('restricted-abort-reason'))), {
    name: 'AbortError',
    message: /cancelled/,
  });
  await assert.rejects(poll(signal()), { message: 'Invalid monitoring response' });
  assert.equal(calls.length, 1);
});

test('poll timeout closes the connection and publishes a gap instead of a zero', { timeout: 5000 }, async (t) => {
  const closed = Promise.withResolvers();
  const { endpoint, calls } = await fixture(t, (res) => {
    res.once('close', closed.resolve);
    res.write('{"status":"success"');
  });
  const samples = [],
    gaps = [],
    warnings = [];
  const svc = createMonitoringService(
    {
      prometheus: [{ endpoint, query, metric: 'lag', label: 'worker', timeout: '500ms' }],
    },
    {
      artifactsDir: process.cwd(),
      onMonitoring: (row) => samples.push(row),
      onMonitoringGap: (source, metric) => gaps.push([source, metric]),
      warning: (message) => warnings.push(message),
    },
  );
  const context = { signal: signal(), reportFailure: assert.fail };
  await svc.prepare(context);
  try {
    await svc.startup(context);
    await closed.promise;
    assert.deepEqual(samples, []);
    assert.deepEqual(gaps, [['worker', 'lag']]);
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /timed out/);
    assert.doesNotMatch(warnings[0], /restricted|127\.0\.0\.1/);
    assert.equal(calls.length, 1);
  } finally {
    await svc.shutdown(context);
  }
});

test('Prometheus tolerates a few seconds of clock skew but not a distant future', async (t) => {
  let data;
  const { endpoint } = await fixture(t, () => data);
  const poll = prometheusSource('prometheus', { endpoint, query, 'max-age': '10s', reducer: 'max' });
  const scalar = (offset) => ({ status: 'success', data: { resultType: 'scalar', result: [now() + offset, '7'] } });
  data = scalar(3);
  assert.equal(await poll(signal()), 7);
  data = scalar(30);
  await assert.rejects(poll(signal()), /future/);
});

test('Mimir sends each source its own single tenant and refuses multi-tenant or path-like ids', async (t) => {
  const { endpoint, calls } = await fixture(t, () => vector('0.5'));
  for (const tenant of ['project-A', 'project-B']) {
    assert.equal(await prometheusSource('mimir', { endpoint, query, tenant })(signal()), 0.5);
  }
  assert.deepEqual(calls.map((c) => c.headers['x-scope-orgid']), ['project-A', 'project-B']);
  for (const tenant of ['project-A|project-B', '..', 'a/b', '']) {
    assert.throws(() => prometheusSource('mimir', { endpoint, query, tenant }), /tenant/, tenant);
  }
  assert.throws(() => prometheusSource('prometheus', { endpoint, query, tenant: 'project-A' }), /tenant/);
  assert.equal(calls.length, 2);
});
