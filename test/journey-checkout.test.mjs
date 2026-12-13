import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {compileJourney} from '@maxoperf/miniperf';

test('recorded checkout expands one intent into the reviewed lock without contacting the store',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'checkout-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const asset=name=>readFile(new URL('../site/assets/'+name,import.meta.url),'utf8');
  const lab=JSON.parse(await asset('checkout.json'));
  const actions=JSON.parse(await asset('shop/actions.json'));
  assert.equal(lab.source,await readFile(new URL('../examples/journey/checkout.yaml',import.meta.url),'utf8'));
  const source=join(dir,'checkout.yaml'),expanded=join(dir,'compiled.yaml');
  await writeFile(source,lab.source);
  await writeFile(expanded,lab.compiled);
  const steps=parse(lab.compiled).scenarios.guest.steps;
  assert.equal(steps[4].ai.mode,'runtime');
  assert.equal(steps[5].ai.instruction,'Perform checkout');
  assert.deepEqual(steps[5].ai.compiled,actions);
  assert.equal(actions.length,21);
  assert.equal(actions.filter(a=>a.click?.css.includes('place-order')).length,1);
  const result=await compileJourney(source,{signal:t.signal,providerId:'codex',compileProvider:{compile:async prompt=>{
    assert.match(prompt,/Perform checkout/);
    return actions;
  }}});
  assert.deepEqual(result.generated,['guest.checkout']);
  assert.deepEqual(parse(await readFile(join(dir,'checkout.lock.yaml'),'utf8')),parse(await asset('checkout.lock.yaml')));
  for(const file of [source,expanded]){
    await compileJourney(file,{signal:t.signal});
    assert.equal((await compileJourney(file,{signal:t.signal,frozen:true})).steps,27);
  }
  assert.equal(lab.scenes.length,8);
  for(const scene of lab.scenes){
    assert.ok(lab.compiled.split('\n')[scene.line-1]?.trim());
    assert.match(scene.image,/^\.\.\/assets\/shop\/[a-z]+\.jpg$/);
    assert.ok((await asset(scene.image.slice(10))).length>1000);
  }
});
