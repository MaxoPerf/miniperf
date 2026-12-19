import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { planJourney } from '@maxoperf/miniperf';
import { startShop } from './shop.mjs';

for (const name of ['v1.yaml', 'browser-v1.yaml']) {
  test(`${name} plans the complete nested fixture without shop effects`, async t => {
    const root = await mkdtemp(join(process.cwd(), '.flow-control-'));
    t.after(() => rm(root,{recursive:true,force:true}));
    const shop = await startShop();
    t.after(shop.close);
    for (const file of ['v1.yaml','nested-v1.yaml','status-v1.yaml','browser-v1.yaml','browser-nested-v1.yaml']) {
      const source = await readFile(new URL(file,import.meta.url),'utf8');
      await writeFile(join(root,file),source.replaceAll('http://127.0.0.1:41421',shop.origin));
    }
    const plan = planJourney(join(root,name),{explain:true});
    assert.equal(plan.length,1);
    assert.deepEqual(shop.effects,[]);
  });
}
