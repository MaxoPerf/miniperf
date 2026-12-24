// tier: integration
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { apmSource } from '../dist/services/apm-source.js';

const token = 'secret+request/=';
const running = { state: 'RUNNING', requestToken: token };

function finished(value, notifications = []) {
  return {
    state: 'SUCCEEDED',
    result: {
      records: [{ timeframe: { start: new Date(Date.now() - 60000).toISOString() }, interval: '60000000000', v: [value] }],
      metadata: { grail: { notifications } },
    },
  };
}

async function fixture(t, respond) {
  const calls = [];
  const server = createServer((req, res) => {
    req.resume();
    calls.push([req.method, req.url, req.headers.authorization]);
    res.statusCode = calls.length === 1 ? 202 : 200;
    res.end(JSON.stringify(respond(calls.length)));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const previous = process.env.MP_DQL_TEST;
  process.env.MP_DQL_TEST = 'dt0s16.private';
  t.after(() => {
    if (previous === undefined) delete process.env.MP_DQL_TEST;
    else process.env.MP_DQL_TEST = previous;
    server.closeAllConnections();
    return new Promise(resolve => server.close(resolve));
  });
  const read = apmSource('dynatrace', {
    endpoint: 'http://127.0.0.1:' + server.address().port,
    'query-key-env': 'MP_DQL_TEST',
    query: 'timeseries v = avg(m)',
  });
  return { calls, poll: () => read(AbortSignal.timeout(6000)) };
}

test('Dynatrace poll responses omit the execute token and may include preview records', async t => {
  const { calls, poll } = await fixture(t, n => [
    running,
    { state: 'NOT_STARTED', progress: 0 },
    { ...finished(99), state: 'RUNNING', progress: 75 },
    finished(0),
  ][n - 1]);
  assert.equal(await poll(), 0);
  const base = '/platform/storage/query/v1/query';
  const bearer = 'Bearer dt0s16.private';
  assert.deepEqual(calls, [
    ['POST', base + ':execute', bearer],
    ...Array(3).fill(['GET', base + ':poll?request-token=secret%2Brequest%2F%3D', bearer]),
  ]);
});

test('Dynatrace rejects WARN truncation before emitting a plausible sample', async t => {
  const { calls, poll } = await fixture(t, n => n === 1 ? running : finished(9, [
    { severity: 'WARN', notificationType: 'API_RECORDS_LIMIT_ADDED', message: token },
  ]));
  await assert.rejects(poll(), { message: 'Partial Dynatrace DQL response' });
  assert.equal(calls.length, 2);
});

test('Dynatrace applies one response byte budget across execute, running and final result', async t => {
  const padding = 'x'.repeat(750000);
  const { calls, poll } = await fixture(t, n => ({
    ...[running, { state: 'RUNNING' }, finished(5)][n - 1], padding,
  }));
  await assert.rejects(poll(), { message: 'APM response size limit exceeded' });
  assert.equal(calls.length, 3);
});

test('Dynatrace stops on expired results without re-executing or publishing the preview', async t => {
  const { calls, poll } = await fixture(t, n => [
    running,
    { ...finished(5), state: 'RUNNING', progress: 70 },
    { state: 'RESULT_GONE' },
  ][n - 1]);
  await assert.rejects(poll(), { message: 'Dynatrace DQL query failed' });
  assert.deepEqual(calls.map(([method]) => method), ['POST', 'GET', 'GET']);
});
