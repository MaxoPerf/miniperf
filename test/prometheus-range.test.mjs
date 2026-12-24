// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { prometheusSource } from '../dist/services/prometheus-source.js';
import { createMonitoringService } from '../dist/services/monitoring.js';

async function fixture(t, respond) {
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const end = Number(url.searchParams.get('end'));
    const series = { metric: { queue: 'private-label' }, values: [[end - 1, '1.001'], [end, '0']] };
    const body = { status: 'success', data: { resultType: 'matrix', result: [series] } };
    res.setHeader('content-type', 'application/json');
    res.end(respond(body, series, end));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });
  return { endpoint: 'http://127.0.0.1:' + server.address().port, query: 'queue_lag_seconds', range: '1s', step: '1s' };
}

test('reject duplicate range labels, observations and warnings before a later key can hide a failure', async (t) => {
  let replace;
  const config = await fixture(t, (body, _, end) => replace(JSON.stringify(body), end));
  const poll = prometheusSource('prometheus', config);
  for (replace of [
    (json) => json.replace('"queue":', '"qu\\u0065ue":"private-alias","queue":'),
    (json, end) => json.replace('"values":', `"values":[[${end - 1},"1"],[${end},"1.001"]],"values":`),
    (json) => json.replace('"status":', '"warnings":["private-warning"],"warnings":[],"status":'),
  ]) {
    await assert.rejects(poll(AbortSignal.timeout(3000)), { message: 'Invalid monitoring response' });
  }
});

test('reject truncation or partial declarations even on apparently complete Mimir grids', async (t) => {
  let patch;
  const config = await fixture(t, (body, series) => {
    patch(body, series);
    return JSON.stringify(body);
  });
  const poll = prometheusSource('mimir', { ...config, tenant: 'scope' });
  for (patch of [
    (body) => { body.truncated = true; },
    (body) => { body.data.isTruncated = true; },
    (body) => { body.data.warnings = ['private-warning']; },
    (_, series) => { series.partial = true; },
    (_, series) => { series.isPartial = true; },
  ]) {
    await assert.rejects(poll(AbortSignal.timeout(3000)), { message: 'Monitoring query returned partial data' });
  }
});

test('a range containing a conflicting instant value records a gap, never a successful zero', async (t) => {
  const config = await fixture(t, (body, series, end) => {
    series.value = [end, '1.001'];
    return JSON.stringify(body);
  });
  const rows = [], gaps = [], warnings = [];
  const service = createMonitoringService(
    { prometheus: [{ ...config, label: 'jobs', metric: 'lag' }] },
    {
      artifactsDir: process.cwd(),
      onMonitoring: (sample) => rows.push(sample),
      onMonitoringGap: (label, metric) => gaps.push([label, metric]),
      warning: (message) => warnings.push(message),
    },
  );
  const ctx = { signal: AbortSignal.timeout(3000), reportFailure: assert.fail };
  await service.prepare(ctx);
  try {
    await service.startup(ctx);
  } finally {
    await service.shutdown(ctx);
  }
  assert.deepEqual(rows, []);
  assert.deepEqual(gaps, [['jobs', 'lag']]);
  assert.equal(warnings.length, 1);
  assert.doesNotMatch(warnings[0], /private|queue_lag_seconds|127\.0\.0\.1/);
});

test('valid large grids allow quoted punctuation and status-like labels, reducing only the latest points', async (t) => {
  const config = await fixture(t, (body, _, end) => {
    body.data.result = Array.from({ length: 33 }, (_, i) => ({
      metric: { queue: 'a:"b\\c:' + i, partial: 'true', warnings: 'label' },
      values: Array.from({ length: 1000 }, (_, j) => [end - 999 + j, j === 999 ? String(i) : '999']),
    }));
    return JSON.stringify(body);
  });
  const poll = prometheusSource('prometheus', { ...config, range: '999s', reducer: 'max' });
  assert.equal(await poll(AbortSignal.timeout(3000)), 32);
});
