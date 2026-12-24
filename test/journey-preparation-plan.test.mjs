// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm,readdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {planJourneyPreparation,compileJourney} from '@maxoperf/miniperf';

test('preparation describes actual predicate owner before compilation without writing',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'preparation-')); t.after(()=>rm(dir,{recursive:true,force:true}));
  const file=join(dir,'shop.yaml');
  await writeFile(file,JSON.stringify({execution:[{scenario:'shop',executor:'http'}],scenarios:{shop:{steps:[
    {request:{url:'https://shop.example/status'}},{if:{ai:'Is the order confirmed?',mode:'compile-on-run'},then:[]}
  ]}}}));
  const planned=await planJourneyPreparation(file,{signal:t.signal});
  assert.deepEqual(await readdir(dir),['shop.yaml']);
  const calls=[];
  await compileJourney(file,{signal:t.signal,compileProvider:{includeOwner:true,compilePredicate:async (request,owner)=>{
    const {signal,...translation}=request; calls.push({owner:owner.scenario+'.'+owner.path,translation:{kind:'predicate',request:translation}});
    return {kind:'compiled',predicate:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]}};
  }}});
  assert.deepEqual(planned,calls);
});
