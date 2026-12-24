// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { apmSource } from '../dist/services/apm-source.js';
import { apmPreset } from '../dist/services/apm-presets.js';
import { MonitorCriteria } from '../dist/monitor-criteria.js';

const path = new URL('./fixtures/apm-presets.json', import.meta.url);
// MaxoPerf pins the same bytes in packages/apm-connectors. Change both together.
const SHA256 = '7307f884966e2ba8abcbfabc965ce15d6d8094e89f65cc61f2bc9e1cd877d690';
const units = { s: 'seconds', '%': 'percent', bytes: 'unspecified', us: 'milliseconds' };

test('every preset expands to the MaxoPerf query, selector, DQL and unit', async () => {
  const bytes = await readFile(path);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), SHA256);
  for (const [provider, presets] of Object.entries(JSON.parse(bytes).presets)) {
    const kind = provider === 'new_relic' ? 'new-relic' : provider;
    for (const [preset, expected] of Object.entries(presets)) {
      const got = apmPreset(kind, { preset, service: 'check out' });
      const fill = (text) => text?.replaceAll('{service}', kind === 'datadog' ? 'check_out' : 'check out');
      assert.deepEqual(
        [got.query, got.selector, got.dql, got.unit, got.scale],
        [fill(expected.query), fill(expected.entitySelector), fill(expected.dql), units[expected.unit], expected.unit === 'us' ? 1000 : 1],
        kind + ' ' + preset,
      );
    }
  }
});

test('a Dynatrace latency preset sends its selector and reads microseconds as milliseconds', async (t) => {
  let sent;
  const server = createServer((req, res) => {
    sent = new URL(req.url, 'http://x').searchParams;
    res.end(JSON.stringify({ result: [{ data: [{ timestamps: [Date.now() - 1000], values: [1001000] }] }] }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  process.env.PRESET_TOKEN = 'token';
  t.after(() => delete process.env.PRESET_TOKEN);
  const read = apmSource('dynatrace', {
    preset: 'latency_p95', service: 'checkout', unit: 'milliseconds', 'query-key-env': 'PRESET_TOKEN',
    endpoint: 'http://127.0.0.1:' + server.address().port,
  });
  assert.equal(await read(new AbortController().signal), 1001);
  assert.equal(sent.get('metricSelector'), 'builtin:service.response.time:percentile(95)');
  assert.equal(sent.get('entitySelector'), 'type(SERVICE),entityName.equals("checkout")');
});

test('presets reject a second query, a wrong unit, a missing service and an unsafe name', () => {
  const base = { preset: 'cpu', service: 'checkout' };
  assert.throws(() => apmPreset('datadog', { ...base, query: 'x' }), /excludes/);
  assert.throws(() => apmPreset('datadog', { ...base, unit: 'seconds' }), /reports percent/);
  assert.throws(() => apmPreset('datadog', { preset: 'cpu' }), /service name/);
  assert.throws(() => apmPreset('new-relic', { ...base, service: "x' OR '1" }), /service name/);
  assert.throws(() => apmPreset('datadog', { ...base, preset: 'disk' }), /Unknown APM preset/);
});

test('a duration threshold follows the preset unit', () => {
  const build = (preset) =>
    new MonitorCriteria(
      [{ module: 'monitoring', datadog: [{ label: 'app', metric: 'm', preset, service: 'checkout' }], criteria: [{ source: 'app', metric: 'm', above: '1s' }] }],
      0,
      () => {},
    );
  build('latency_p95');
  assert.throws(() => build('cpu'), /seconds or milliseconds/);
});
