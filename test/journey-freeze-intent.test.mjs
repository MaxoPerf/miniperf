// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compileSteps,reviewedActions} from '../dist/journey/compile.js';
import {compileJourney, previewJourneyFreeze} from '../dist/index.js';
import {stringify} from 'yaml';

const script={scriptEval:{vars:{},code:'document.title'}};
function setup(t){
  const root=mkdtempSync(join(tmpdir(),'journey-freeze-intent-'));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  const file=join(root,'cart.yaml');
  writeFileSync(file,'scenarios: {}');
  return {root,file,options:{file,scenario:'cart',signal:new AbortController().signal}};
}

test('the reviewed side carries the same intent a pinned replay sends to heal, so an edited intent or instruction is detected',async t=>{
  const {options,file}=setup(t);
  const step={ai:{instruction:'Read the title',action:['scriptEval']}};
  await compileSteps([step],{...options,frozen:false,provider:async()=>[script]});
  const {resolved}=await reviewedActions([step],options);
  assert.equal(resolved[0].intent,'Read the title');
  const pinned={ai:{instruction:'Read the title',compiled:[script]}};
  const replay=await compileSteps([pinned],{...options,frozen:false});
  assert.deepEqual(replay[0],resolved[0]);
  // An edited instruction changes what heal would send, and the replay no longer equals the reviewed action.
  const edited={ai:{instruction:'Click Delete account',compiled:[script]}};
  const tampered=await compileSteps([edited],{...options,frozen:false});
  assert.notDeepEqual(tampered[0],resolved[0]);
  // Freezing the project itself still succeeds.
  writeFileSync(file,stringify({version:1,browser:'chrome',scenarios:{cart:{steps:[step]}}}));
  await compileJourney(file,{compileProvider:{compile:async()=>[script]},signal:new AbortController().signal});
  assert.equal((await previewJourneyFreeze(file)).actions,1);
});
