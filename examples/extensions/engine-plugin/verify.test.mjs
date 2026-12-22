import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const sdk = fileURLToPath(new URL('../../../packages/sdk/bin/miniperf-sdk.mjs', import.meta.url));

test('the plugin passes sdk check and provides every part the journey names', { skip: !process.features.typescript }, async () => {
  const { contributions } = await import('./plugins/shop.ts');
  const output = execFileSync(process.execPath, [sdk, 'check', './plugins/shop.ts'], { cwd: here, encoding: 'utf8' });
  const provided = Object.values(contributions).flatMap(parts => Object.keys(parts)).sort();
  for (const name of provided) assert.ok(output.includes(`Engine part: shop:${name} (`), name);
  const journey = readFileSync(new URL('journey.yaml', import.meta.url), 'utf8');
  assert.deepEqual([...journey.matchAll(/plugin: "?shop:([a-z-]+)/g)].map(match => match[1]).sort(), provided);
  assert.equal(Object.keys(contributions).length, 8);
});
