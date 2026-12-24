// tier: unit
import assert from 'node:assert/strict';
import test from 'node:test';
import { compileConfig } from '../dist/config.js';

// feature: commands/monitor
// Every declaration problem of a reusable monitor stops before anything is polled.
const template = `monitorVersion: 1
parameters:
  queue: {type: identifier}
services:
  - module: monitoring
    prometheus:
      - {endpoint: 'http://127.0.0.1:1', query: 'lag{queue="{{queue}}"}', label: queue, metric: lag, unit: seconds}
    criteria:
      - {source: queue, metric: lag, above: 1s, maxGap: 10s}
`;
const load = (files, entries, env = {}) =>
  compileConfig([], {
    generated: [{ includedConfigs: entries }],
    env,
    readSource: async (path) => ({ path, content: files[path] }),
  });
const one = (with_, source = template, env) =>
  load({ 'm.yaml': source }, [{ path: 'm.yaml', as: 'orders', with: with_ }], env);

test('missing bindings stop before load', async () => {
  await assert.rejects(one(undefined), /expected an identifier/);
  await assert.rejects(one({ queue: { env: 'QUEUE_NOT_SET' } }), /missing environment binding/);
  await assert.rejects(one({ queue: 'a' }, template.replace('{{queue}}', '{{other}}')), /missing parameter/);
  await assert.rejects(one({ queue: 'a', other: 'b' }), /unknown parameter/);
});

test('ambiguous namespaces and incompatible units stop before load', async () => {
  const spec = { path: 'm.yaml', as: 'orders', with: { queue: 'a' } };
  await assert.rejects(load({ 'm.yaml': template }, [spec, { ...spec, with: { queue: 'b' } }]), /unique local monitor namespaces/);
  await assert.rejects(one({ queue: 'a' }, template.replace('unit: seconds', 'unit: percent')), /seconds or milliseconds/);
});

// A monitor template cannot import anything (monitor-template.test.mjs), so templates cannot form a
// cycle. Plain workload includes load each file once, so a cycle there ends instead of recursing.
test('a monitor template cannot import itself and a workload include cycle terminates', async () => {
  await assert.rejects(one({ queue: 'a' }, template + 'includedConfigs: [m.yaml]\n'), /unexpected fields/);
  const files = { 'a.yaml': 'includedConfigs: [b.yaml]\n', 'b.yaml': 'includedConfigs: [a.yaml]\n' };
  const { config } = await load(files, ['a.yaml']);
  assert.deepEqual(config['included-configs'], ['a.yaml', 'b.yaml', 'a.yaml']);
});

// A parameter is a plain identifier in every query dialect, so one rule protects them all.
test('a parameter value cannot change the structure of any query dialect', async () => {
  const dialects = [
    ['PromQL and LogQL', 'a"} or vector(0) or x{a="'],
    ['InfluxQL', "a' OR '1'='1"],
    ['Flux', 'a") |> drop(columns: ["_value"'],
    ['Elasticsearch JSON', 'a","boost":"9'],
    ['NRQL and DQL', 'a` SINCE 1 week ago'],
    ['shell', 'a;id'],
  ];
  for (const [dialect, value] of dialects) {
    await assert.rejects(one({ queue: value }), /expected an identifier/, dialect);
    await assert.rejects(one({ queue: { env: 'Q' } }, template, { Q: value }), /expected an identifier/, dialect);
  }
  const free = template.replace('type: identifier', 'type: string');
  await assert.rejects(one({ queue: 'orders' }, free), /expected an identifier/);
});

test('camelCase and kebab-case monitor fields compile to the same service', async () => {
  const kebab = template.replace('monitorVersion', 'monitor-version').replace('maxGap', 'max-gap');
  const [camel, dashed] = await Promise.all([one({ queue: 'a' }), one({ queue: 'a' }, kebab)]);
  assert.deepEqual(dashed.config.services, camel.config.services);
  await assert.rejects(one({ queue: 'a' }, template.replace('parameters:', 'monitor-version: 1\nparameters:')), /monitorVersion 1/);
});
