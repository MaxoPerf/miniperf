// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { compileConfig } from '../dist/config.js';

const content = `monitor-version: 1
parameters:
  queue: {type: identifier}
  limit: {type: number, default: 10}
profiles:
  local: {queue: demo, limit: 30}
services:
  - module: monitoring
    command:
      - command: [/usr/bin/printf, '%s', '{{queue}}']
        label: queue
        metric: depth
        unit: count
    criteria:
      - {source: queue, metric: depth, above: '{{limit}}'}
`;
const spec = { path: 'monitor.yaml', as: 'orders', profile: 'local' };
const load = (entries, source = content, env = {}) =>
  compileConfig([], {
    generated: [{ 'included-configs': entries }],
    env,
    readSource: async (path) => ({ path, content: source }),
  });

test('scoped includes verify the digest and apply explicit values over profiles and defaults', async () => {
  const sha256 = createHash('sha256').update(content).digest('hex');
  const { config } = await load(
    [
      { ...spec, sha256 },
      { ...spec, as: 'refunds', with: { limit: { env: 'LIMIT' } } },
      { path: spec.path, as: 'returns', with: { queue: 'incoming' } },
    ],
    content,
    { LIMIT: '40' },
  );
  const [service] = config.services;
  assert.deepEqual(
    service.criteria.map((x) => [x.source, x.above]),
    [
      ['orders.queue', 30],
      ['refunds.queue', 40],
      ['returns.queue', 10],
    ],
  );
  assert.deepEqual(
    service.command.map((x) => x.command.at(-1)),
    ['demo', 'demo', 'incoming'],
  );
  await assert.rejects(load([{ ...spec, sha256 }], content + '\n'), /changed monitor/);
});

test('scoped monitors cannot contain other imports, change the executable or introduce ambiguous signals', async () => {
  await assert.rejects(load([spec, spec.path]), /Ambiguous/);
  await assert.rejects(load([spec], content + 'includedConfigs: [monitor.yaml]\n'), /unexpected fields/);
  await assert.rejects(load([spec], content.replace('/usr/bin/printf', "'{{queue}}'")), /executable/);
  await assert.rejects(load([spec], content.replace("above: '{{limit}}'", 'above: 1s')), /unit/);
  await assert.rejects(load([spec], content.replace('source: queue', 'source: wrong')), /unbound/);
  await assert.rejects(load([{ ...spec, profile: 'missing' }]), /profile/);
  await assert.rejects(load([{ ...spec, path: 'https://example.test/monitor.yaml' }]), /local file/);
});

test('the published queue template and workload bind profiles without contacting Prometheus', async () => {
  const { readFile } = await import('node:fs/promises');
  const guide = await readFile(new URL('../site/guides/monitor-criteria.md', import.meta.url), 'utf8');
  const section = guide.split('### Check two queues from one file')[1].split('### Handle spikes')[0];
  const blocks = [...section.matchAll(/\x60{3}yaml\n([\s\S]*?)\x60{3}/g)].map((match) => match[1]);
  assert.equal(blocks.length, 2);
  const files = new Map([
    ['lag.yaml', blocks[0]],
    ['two.yaml', blocks[1]],
  ]);
  const { config } = await compileConfig(['two.yaml'], {
    env: { RETURN_QUEUE: 'refunds' },
    readSource: async (path) => ({ path, content: files.get(path) }),
  });
  const [service] = config.services;
  assert.deepEqual(
    service.prometheus.map((item) => item.query),
    ['lag_ms{queue="orders"}', 'lag_ms{queue="refunds"}'],
  );
  assert.deepEqual(
    service.criteria.map((item) => item.above),
    ['1s', '500ms'],
  );
});

const withCriteria = `monitor-version: 1
parameters:
  queue: {type: identifier}
connections:
  store: {endpoint: 'http://127.0.0.1:9090', tokenEnv: STORE_TOKEN}
services:
  - module: monitoring
    prometheus:
      - {connection: store, query: 'in{queue="{{queue}}"}', label: queue, metric: inflow, unit: count}
      - {connection: store, query: 'out{queue="{{queue}}"}', label: queue, metric: outflow, unit: count}
    criteria:
      - {source: queue, metric: backlog, above: 5}
derived:
  - label: queue
    metric: backlog
    op: difference
    of: [{source: queue, metric: inflow}, {source: queue, metric: outflow}]
  - {label: queue, metric: drain, op: ratio, of: [{source: queue, metric: outflow}, {source: queue, metric: inflow}]}
`;

test('one include with connections and derived signals imports twice with different queues', async () => {
  const { config } = await load(
    [
      { path: 'm.yaml', as: 'orders', with: { queue: 'orders' } },
      { path: 'm.yaml', as: 'returns', with: { queue: 'returns' } },
    ],
    withCriteria,
  );
  const [service] = config.services;
  assert.deepEqual(
    service.prometheus.map((x) => [x.label, x.query, x.endpoint, x.tokenEnv ?? x['token-env']]),
    [
      ['orders.queue', 'in{queue="orders"}', 'http://127.0.0.1:9090', 'STORE_TOKEN'],
      ['orders.queue', 'out{queue="orders"}', 'http://127.0.0.1:9090', 'STORE_TOKEN'],
      ['returns.queue', 'in{queue="returns"}', 'http://127.0.0.1:9090', 'STORE_TOKEN'],
      ['returns.queue', 'out{queue="returns"}', 'http://127.0.0.1:9090', 'STORE_TOKEN'],
    ],
  );
  assert.deepEqual(
    service.derived.map((x) => [x.label, x.metric, x.op, x.unit, x.of[0].source]),
    [
      ['orders.queue', 'backlog', 'difference', 'count', 'orders.queue'],
      ['orders.queue', 'drain', 'ratio', 'ratio', 'orders.queue'],
      ['returns.queue', 'backlog', 'difference', 'count', 'returns.queue'],
      ['returns.queue', 'drain', 'ratio', 'ratio', 'returns.queue'],
    ],
  );
});

test('connections and derived signals reject unknown, overriding and unit-incompatible declarations', async () => {
  const one = [{ path: 'm.yaml', as: 'orders', with: { queue: 'orders' } }];
  await assert.rejects(load(one, withCriteria.replace('connection: store, query: \'in', 'connection: nope, query: \'in')), /unknown connection/);
  await assert.rejects(load(one, withCriteria.replace("{connection: store, query: 'in", "{connection: store, endpoint: 'http://x', query: 'in")), /overridden/);
  await assert.rejects(load(one, withCriteria.replace('source: queue, metric: inflow}, {source: queue, metric: outflow', 'source: queue, metric: inflow}, {source: queue, metric: missing')), /unbound derived/);
  await assert.rejects(load(one, withCriteria.replace("label: queue, metric: outflow, unit: count", "label: queue, metric: outflow, unit: seconds")), /unit-incompatible/);
  await assert.rejects(load(one, withCriteria.replace('op: difference', 'op: modulo')), /Invalid derived/);
});
