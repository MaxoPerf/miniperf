// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apmSource } from '../dist/services/apm-source.js';

const path = new URL('./fixtures/apm-parity.json', import.meta.url);
// The same file, byte for byte, is checked by MaxoPerf's own connector. Change both together.
const SHA256 = '28abe0478e43b12c5a81e4e684780d572afe037a2417e5083632807772fbab64';

test('the shared vendor fixture is the one MaxoPerf pins', async () => {
  assert.equal(createHash('sha256').update(await readFile(path)).digest('hex'), SHA256);
});

// Offsets in the fixture are relative to the end of the window the connector asked for.
function shift(provider, response, to) {
  const body = structuredClone(response);
  if (provider === 'datadog') for (const series of body.series ?? []) series.pointlist = series.pointlist.map(([offset, value]) => [to + offset, value]);
  if (provider === 'new-relic') for (const row of body.data?.actor.account.nrql.results ?? []) row.beginTimeSeconds = to / 1000 + row.beginTimeSeconds;
  if (provider === 'dynatrace') for (const metric of body.result ?? []) for (const data of metric.data) data.timestamps = data.timestamps.map(offset => to + offset);
  return body;
}

// The window each vendor request carries, in milliseconds. Later Dynatrace pages carry only their key.
async function windowOf(provider, req) {
  if (provider === 'new-relic') {
    let raw = '';
    for await (const part of req) raw += part;
    const [, from, to] = /SINCE (\d+) UNTIL (\d+)/.exec(JSON.parse(raw).variables.nrql);
    return { from: Number(from), to: Number(to) };
  }
  const params = new URL(req.url, 'http://x').searchParams;
  if (params.has('nextPageKey')) return { key: params.get('nextPageKey') };
  const unit = provider === 'datadog' ? 1000 : 1;
  return { from: Number(params.get('from')) * unit, to: Number(params.get('to')) * unit };
}

const settings = {
  datadog: { query: 'avg:a{*} by {host}', 'api-key-env': 'MP_PARITY_API' },
  'new-relic': { query: 'SELECT average(x) FROM Metric FACET host', 'account-id': '1234567' },
  dynatrace: { query: 'builtin:host.cpu.usage', site: undefined },
};

for (const reducer of ['min', 'max', 'sum']) test('shared APM fixture gives the connector result under reducer ' + reducer, async t => {
  const fixture = JSON.parse(await readFile(path, 'utf8'));
  assert.deepEqual([...new Set(fixture.cases.map(item => item.provider))].sort(), ['datadog', 'dynatrace', 'new-relic']);
  process.env.MP_PARITY_API = 'ingest-key';
  process.env.MP_PARITY_QUERY = 'query-key';
  t.after(() => { delete process.env.MP_PARITY_API; delete process.env.MP_PARITY_QUERY; });
  for (const item of fixture.cases) {
    let requests = 0, to;
    const keys = [];
    const server = createServer(async (req, res) => {
      const window = await windowOf(item.provider, req);
      if (window.key) keys.push(window.key);
      else {
        // Datadog takes whole seconds, so its window may be rounded by one.
        assert.ok(Math.abs(window.to - window.from - 120_000) <= 1000, item.name + ' window');
        to = window.to;
      }
      let body = [item.response, ...(item.pages ?? [])][requests] ?? item.response;
      if (item.endless) body = { ...item.response, nextPageKey: 'key-' + requests };
      requests++;
      res.statusCode = item.status ?? 200;
      res.end(JSON.stringify(shift(item.provider, body, to)));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const {site, ...rest} = settings[item.provider];
      const poll = apmSource(item.provider, {
        ...rest, endpoint: 'http://127.0.0.1:' + server.address().port + '/',
        'query-key-env': 'MP_PARITY_QUERY', window: '2m', reducer,
      });
      // A monitor verdict never rests on part of an answer: MiniPerf fails a truncated read.
      if (item.failure || item.endless) {
        await assert.rejects(poll(AbortSignal.timeout(3000)),
          item.endless ? /pagination limit/ : item.status ? new RegExp('HTTP ' + item.status) : /./, item.name);
        continue;
      }
      const values = Object.values(item.latest);
      const expected = { min: Math.min(...values), max: Math.max(...values), sum: values.reduce((a, b) => a + b, 0) }[reducer];
      assert.equal(await poll(AbortSignal.timeout(3000)), expected, item.name);
      assert.deepEqual(keys, (item.pages ?? []).length ? [item.response.nextPageKey] : [], item.name);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
});

// Series labels: `reducer: each` names every series as the connector's chart does.
test('shared APM fixture keeps the connector series labels under reducer each', async t => {
  const fixture = JSON.parse(await readFile(path, 'utf8'));
  process.env.MP_PARITY_API = 'ingest-key';
  process.env.MP_PARITY_QUERY = 'query-key';
  t.after(() => { delete process.env.MP_PARITY_API; delete process.env.MP_PARITY_QUERY; });
  let labelled = 0;
  for (const item of fixture.cases.filter(item => !item.failure && !item.endless)) {
    let requests = 0, to;
    const server = createServer(async (req, res) => {
      const window = await windowOf(item.provider, req);
      if (!window.key) to = window.to;
      res.end(JSON.stringify(shift(item.provider, [item.response, ...(item.pages ?? [])][requests++], to)));
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    try {
      const {site, ...rest} = settings[item.provider];
      const poll = apmSource(item.provider, {
        ...rest, endpoint: 'http://127.0.0.1:' + server.address().port + '/',
        'query-key-env': 'MP_PARITY_QUERY', window: '2m', reducer: 'each',
      });
      const rows = await poll(AbortSignal.timeout(3000));
      assert.deepEqual(Object.fromEntries(rows.map(row => [row.series, row.value])), item.latest, item.name);
      labelled++;
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
    }
  }
  assert.ok(labelled >= 4);
});
