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
  const guide = await readFile(new URL('../site/guides/monitoring.md', import.meta.url), 'utf8');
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
