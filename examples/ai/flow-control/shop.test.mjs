import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startShop } from './shop.mjs';

test('shop exposes pending twice then confirmed and records authored effects', async t => {
  const shop = await startShop();
  t.after(shop.close);
  for (const status of ['pending', 'pending', 'confirmed']) {
    const response = await fetch(`${shop.origin}/orders/17/status`);
    assert.deepEqual(await response.json(), { status });
  }
  assert.equal((await fetch(`${shop.origin}/orders/17/receipt`, { method: 'POST' })).status, 204);
  assert.deepEqual(shop.effects, ['receipt']);
  assert.equal((await fetch(`${shop.origin}/orders/17/unknown`, { method: 'POST' })).status, 404);
  assert.deepEqual(shop.effects, ['receipt']);
});

test('shop page provides browser controls backed by the status and effect endpoints', async t => {
  const shop = await startShop();
  t.after(shop.close);
  const response = await fetch(`${shop.origin}/orders/17`);
  assert.equal(response.status, 200);
  const html = await response.text();
  for (const id of ['status', 'receipt', 'notify', 'return', 'next']) assert.match(html, new RegExp(`id="${id}"`));
  assert.match(html, /fetch\('\/orders\/17\//);
});
