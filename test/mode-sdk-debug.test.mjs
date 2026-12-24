// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, writeFile, readFile, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {parse} from 'yaml';
import {importAIInstructions, compileJourney} from '@maxoperf/miniperf';
import {debugPlan} from '../dist/assistant/journey-debug.js';

for (const [prefix,mode] of [['@auto ','auto'],['@compiled ','compiled'],['@onrun ','compile-on-run'],['@runtime ','runtime'],['',undefined]]) {
  test(`public SDK preserves ${mode ?? 'default'} and restricted debug refuses it`,()=>{
    const source=prefix+'If the order is confirmed:\n  Click continue';
    const yaml=importAIInstructions(source).yaml;
    const condition=parse(yaml).scenarios.main.steps[0].steps[0].if;
    assert.equal(condition.ai,'the order is confirmed');
    assert.equal(condition.mode,mode);
    assert.throws(()=>debugPlan({path:'test.yaml',text:yaml},'http://127.0.0.1:8080'),/Debug requires/);
  });
}

test('public SDK locks the typed rule and refuses a changed source',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'sdk-rule-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  const write=question=>writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'https://shop.example/status'}},{if:{ai:question,mode:'compiled'},then:[]}
  ]}}}));
  await write('Is the order confirmed?');
  const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};
  await compileJourney(file,{signal:t.signal,compileProvider:{compilePredicate:async()=>({kind:'compiled',predicate})}});
  const lock=await readFile(join(dir,'shop.lock.yaml'),'utf8');
  assert.match(lock,/status/);
  assert.match(lock,/200/);
  await write('Is the order shipped?');
  await assert.rejects(compileJourney(file,{signal:t.signal,frozen:true}),/stale/i);
});
