// tier: integration
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileJourney, createJourneyProvider, planJourney, runJourney } from '@maxoperf/miniperf';
import { startShop } from './shop.mjs';

async function project(t) {
  const root = await mkdtemp(join(tmpdir(), 'flow-control-'));
  t.after(() => rm(root,{recursive:true,force:true}));
  const shop = await startShop();
  t.after(shop.close);
  for (const file of ['v1.yaml','nested-v1.yaml','status-v1.yaml','browser-v1.yaml','browser-nested-v1.yaml']) {
    const source = await readFile(new URL(file,import.meta.url),'utf8');
    await writeFile(join(root,file),source.replaceAll('http://127.0.0.1:41421',shop.origin));
  }
  return {root,shop};
}

for (const name of ['v1.yaml', 'browser-v1.yaml']) {
  test(`${name} plans the complete nested fixture without shop effects`, async t => {
    const {root,shop} = await project(t);
    const plan = planJourney(join(root,name),{explain:true});
    assert.equal(plan.length,1);
    assert.deepEqual(shop.effects,[]);
  });
}

test('the full HTTP journey confirms the order and posts a single receipt', async t => {
  const {root,shop} = await project(t);
  const file = join(root,'v1.yaml');
  await compileJourney(file,{signal:t.signal});
  const provider = createJourneyProvider({provider:'local',model:'fixture',signal:t.signal,endpoint:shop.origin+'/v1'});
  const receipts = [];
  await runJourney(file,{signal:t.signal,directory:join(root,'out'),frozen:true,
    runtimeProvider:provider,onRuntimeReceipt:row=>receipts.push(row)});
  assert.deepEqual(shop.effects,['receipt']);
  assert.deepEqual(receipts.filter(row=>row.event==='terminal').map(row=>row.outcome),
    Array(7).fill('passed'));
});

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
