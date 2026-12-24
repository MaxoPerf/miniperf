// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile,access} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {parse,stringify} from 'yaml';
import {compileJourney,packJourney,previewJourneyBundle,compareJourneyCompilation,activateJourneyCompilation} from '@maxoperf/miniperf';

async function fixture(t){
  const root=await mkdtemp(join(tmpdir(),'compile-scope-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,stringify({scenarios:{shop:{steps:[{ai:'Choose cart'},{ai:'Pay now'}]},other:{steps:[{ai:'Open help'}]}}}));
  const calls=[];
  const provider=id=>({compile:async input=>{calls.push(JSON.stringify(input).includes('Open help')?'other':'shop');return [{click:{css:'#'+id}}];}});
  const lock=async()=>parse(await readFile(join(root,'shop.lock.yaml'),'utf8'));
  return {root,file,calls,provider,lock,signal:t.signal};
}

// covers: compile one scenario by name, compile once per run scope
test('compiling a scenario by name touches only that scenario and a repeat in the same scope makes no provider call',async t=>{
  const {file,calls,provider,lock,signal}=await fixture(t);
  await compileJourney(file,{signal,scenario:'other',compileProvider:provider('a')});
  assert.deepEqual(Object.keys((await lock()).scenarios),['other']);
  assert.deepEqual(calls,['other']);
  await compileJourney(file,{signal,scenario:'other',compileProvider:provider('a')});
  assert.equal(calls.length,1,'a second compile of an unchanged scope is free');
  await compileJourney(file,{signal,compileProvider:provider('b')});
  assert.deepEqual(Object.keys((await lock()).scenarios).sort(),['other','shop']);
  assert.equal(calls.length,3,'the whole project adds one call per shop line and none for other');
  await compileJourney(file,{signal,compileProvider:provider('c')});
  assert.equal(calls.length,3,'compile once per run scope: unchanged lines are never compiled again');
  await assert.rejects(compileJourney(file,{signal,scenario:'nope',compileProvider:provider('d')}),/No matching execution/);
  assert.equal(calls.length,3);
});

// covers: version comparison, activation and rollback
test('compare reports the changed step, activation backs up and rollback restores the earlier lock bytes',async t=>{
  const {root,file,provider,signal}=await fixture(t);
  await writeFile(file,stringify({scenarios:{main:{steps:[{id:'pick',ai:'Pick option'}]}}}));
  const lockFile=join(root,'shop.lock.yaml');
  await compileJourney(file,{signal,compileProvider:provider('original')});
  const original=await readFile(lockFile,'utf8');
  await packJourney(file,join(root,'saved.json'),previewJourneyBundle(file).revision);
  await rm(lockFile);
  await compileJourney(file,{signal,compileProvider:provider('later')});
  const later=await readFile(lockFile,'utf8');
  assert.notEqual(later,original);
  const review=await compareJourneyCompilation(file,join(root,'saved.json'),{signal});
  assert.equal(review.changes.length,1);
  assert.equal(review.changes[0].id,'pick');
  await assert.rejects(activateJourneyCompilation(file,join(root,'saved.json'),{signal,revision:'wrong',backup:join(root,'b.json')}),/mismatch/);
  assert.equal(await readFile(lockFile,'utf8'),later,'a rejected activation changes nothing');
  await activateJourneyCompilation(file,join(root,'saved.json'),{signal,revision:review.revision,backup:join(root,'b.json')});
  assert.equal(await readFile(lockFile,'utf8'),original);
  const back=await compareJourneyCompilation(file,join(root,'b.json'),{signal});
  await activateJourneyCompilation(file,join(root,'b.json'),{signal,revision:back.revision,backup:join(root,'c.json')});
  assert.equal(await readFile(lockFile,'utf8'),later,'rollback to the backup restores the later version');
  await assert.rejects(access(join(root,'missing.json')));
});
