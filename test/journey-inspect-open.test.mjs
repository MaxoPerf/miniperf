// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,inspectFrozenPlan} from '../dist/journey/api.js';

const source=`version: 1
execution:
  - {scenario: shop, executor: http, concurrency: 1, iterations: 1}
scenarios:
  shop:
    steps:
      - request: {url: "http://127.0.0.1:9/status"}
      - decide: {ai: Is the shop ready?, mode: compiled}
        save: ready
`;
const predicate={version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]};

async function project(t){
  const root=await mkdtemp(join(tmpdir(),'inspect-open-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,source);
  return file;
}
const signal=()=>AbortSignal.timeout(30000);

test('a source with no lock and an open question is reviewed as unresolved when the caller allows it',async t=>{
  const file=await project(t);
  const inspection={allowOpen:true};
  const plan=await inspectFrozenPlan(file,signal(),undefined,inspection);
  assert.deepEqual(inspection.unresolved,[{scenario:'shop',path:'steps[1]'}]);
  assert.equal(plan.executions[0].runtime,false);
  assert.equal(inspection.journeyEvidenceEligible,undefined);
});

test('the same source is refused as before when the caller does not allow it',async t=>{
  const file=await project(t);
  await assert.rejects(inspectFrozenPlan(file,signal()),/frozen compilation lock is stale or missing/);
});

test('a lock that exists must still match: a changed source throws even when open questions are allowed',async t=>{
  const file=await project(t);
  await compileJourney(file,{signal:signal(),compileProvider:{compile:async()=>{throw Error('unexpected action');},compilePredicate:async()=>({kind:'compiled',predicate})}});
  const inspection={allowOpen:true};
  await inspectFrozenPlan(file,signal(),undefined,inspection);
  assert.equal(inspection.unresolved,undefined);
  await writeFile(file,source.replace('Is the shop ready?','Is the shop open?'));
  await assert.rejects(inspectFrozenPlan(file,signal(),undefined,{allowOpen:true}),/stale or missing/);
});

test('a source without any question inspects the same with or without the permission',async t=>{
  const file=await project(t);
  await writeFile(file,source.replace(/      - decide[\s\S]*$/,''));
  const inspection={allowOpen:true};
  const allowed=await inspectFrozenPlan(file,signal(),undefined,inspection);
  const plain=await inspectFrozenPlan(file,signal());
  assert.equal(inspection.unresolved,undefined);
  assert.deepEqual(allowed,plain);
});
