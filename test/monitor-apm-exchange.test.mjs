// tier: unit
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parse, stringify } from 'yaml';
import { journeyBundle, packJourney, unpackJourney, inspectJourneyBundle } from '../dist/journey/exchange.js';
import { readMonitors, resolveMonitors } from '../dist/journey/monitors.js';

test('APM references, parameters and criteria survive pack, inspect and unpack without a key', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'mp-apm-exchange-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const secret = 'sentinel-hosted-key';
  Object.assign(process.env, { DD_API_KEY: secret, DD_APP_KEY: secret, SERVICE: 'checkout' });
  t.after(() => ['DD_API_KEY', 'DD_APP_KEY', 'SERVICE'].forEach((name) => delete process.env[name]));
  const include = stringify({
    monitorVersion: 1,
    parameters: { service: { type: 'identifier' } },
    services: [
      {
        module: 'monitoring',
        datadog: [{ label: 'api', metric: 'p95', preset: 'latency_p95', service: '{{service}}', reducer: 'each', 'api-key-env': 'DD_API_KEY', 'query-key-env': 'DD_APP_KEY' }],
        criteria: [{ source: 'api', metric: 'p95', above: '1s' }],
      },
    ],
  });
  await writeFile(join(dir, 'apm.yaml'), include);
  const project = {
    execution: [{ scenario: 'shop', executor: 'http' }],
    scenarios: { shop: { steps: [{ request: { url: 'http://127.0.0.1:1/' } }] } },
    monitors: { include: [{ path: 'apm.yaml', as: 'shop', sha256: createHash('sha256').update(include).digest('hex'), with: { service: { env: 'SERVICE' } } }] },
  };
  const file = join(dir, 'shop.yaml');
  await writeFile(file, stringify(project));
  const archive = join(dir, 'shop.json');
  const review = journeyBundle(file).summary;
  await packJourney(file, archive, review.revision);
  assert.deepEqual(await inspectJourneyBundle(archive), review);
  const copy = join(dir, 'copy');
  assert.deepEqual(await unpackJourney(archive, copy, review.revision), review);
  for (const name of ['shop.yaml', 'apm.yaml']) assert.equal(await readFile(join(copy, name), 'utf8'), await readFile(join(dir, name), 'utf8'), name);
  const restored = parse(await readFile(join(copy, 'shop.yaml'), 'utf8'));
  const resolved = resolveMonitors(readMonitors(restored.monitors, copy), process.env);
  assert.deepEqual(resolved, resolveMonitors(readMonitors(project.monitors, dir), process.env));
  assert.equal(resolved.datadog[0].service, 'checkout');
  const packed = await readFile(archive, 'utf8');
  assert.ok(!packed.includes(secret));
  assert.ok(!Object.values(JSON.parse(packed).files).some((content) => Buffer.from(content, 'base64').toString('utf8').includes(secret)));
});
