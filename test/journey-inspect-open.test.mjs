// tier: integration
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {compileJourney,packJourney,previewJourneyBundle} from '@maxoperf/miniperf';
import {inspectForRuntimeBroker} from '../dist/journey/exchange.js';

const question='      - decide: {ai: Is the shop ready?, mode: compiled}\n        save: ready\n';
const live='      - ai: {mode: runtime, instruction: The order is paid}\n';
const first={http:'      - request: {url: "http://127.0.0.1:9/status"}\n',journey:'      - go: http://127.0.0.1:9/\n'};
const source=(executor,steps)=>'version: 1\nexecution:\n  - {scenario: shop, executor: '+executor+', concurrency: 1, iterations: 1}\nscenarios:\n  shop:\n    steps:\n'+steps;
const predicates={http:{version:1,domain:'http',cases:[{test:{kind:'status',equals:200},value:true}]},
  browser:{version:2,domain:'browser',cases:[{test:{kind:'page',field:'url',op:'contains',text:'/'},value:true}]}};
const compileProvider={compile:async()=>{throw Error('unexpected action');},
  compilePredicate:async request=>({kind:'compiled',predicate:predicates[request.domain]})};
const signal=()=>AbortSignal.timeout(30000);

async function project(t,text){
  const root=await mkdtemp(join(tmpdir(),'inspect-open-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'shop.yaml');
  await writeFile(file,text);
  return {file,root};
}
async function archive(file,root,name){
  const out=join(root,name);
  await packJourney(file,out,previewJourneyBundle(file).revision);
  return {out,revision:previewJourneyBundle(file).revision};
}

for(const executor of ['http','journey']){
  for(const [label,steps] of [['an open question',first[executor]+question],['an open question beside a live step',first[executor]+question+live]]){
    test(executor+': '+label+' without a lock is reviewed like the compiled source, plus the unresolved list',async t=>{
      const {file,root}=await project(t,source(executor,steps));
      const open=await archive(file,root,'open.json');
      const report=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
      assert.deepEqual(report.unresolved,[{scenario:'shop',path:'steps[1]',mode:'compiled'}]);
      await compileJourney(file,{signal:signal(),compileProvider});
      const done=await archive(file,root,'done.json');
      const compiled=await inspectForRuntimeBroker(done.out,done.revision,signal());
      assert.deepEqual(report.plan,compiled.plan);
      assert.deepEqual(report.runtimeNodes,compiled.runtimeNodes);
      assert.equal(report.plan.executions[0].runtime,steps.includes('runtime'));
      assert.equal(compiled.unresolved,undefined);
    });
  }
}

test('an open English step is refused with the compile command, with or without a question beside it',async t=>{
  const {file,root}=await project(t,source('journey','      - Click the buy button\n'+question));
  const open=await archive(file,root,'open.json');
  await assert.rejects(inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true}),/needs an AI provider to compile[\s\S]*miniperf compile/);
});

test('without the permission the same source is refused as before',async t=>{
  const {file,root}=await project(t,source('http',first.http+question));
  const open=await archive(file,root,'open.json');
  await assert.rejects(inspectForRuntimeBroker(open.out,open.revision,signal()),/frozen compilation lock is stale or missing/);
});

test('a lock that exists must still match: a changed question throws even with the permission',async t=>{
  const text=source('http',first.http+question);
  const {file,root}=await project(t,text);
  await compileJourney(file,{signal:signal(),compileProvider});
  await writeFile(file,text.replace('Is the shop ready?','Is the shop open?'));
  const stale=await archive(file,root,'stale.json');
  await assert.rejects(inspectForRuntimeBroker(stale.out,stale.revision,signal(),{allowOpen:true}),/stale or missing/);
});

test('a source without any question inspects the same with or without the permission',async t=>{
  const {file,root}=await project(t,source('http',first.http));
  const open=await archive(file,root,'open.json');
  const allowed=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
  assert.deepEqual(allowed,await inspectForRuntimeBroker(open.out,open.revision,signal()));
});

test('a live question needs no stand-in: it is reviewed as live and nothing is unresolved',async t=>{
  const {file,root}=await project(t,source('http',first.http+question.replace('mode: compiled','mode: runtime')));
  const open=await archive(file,root,'open.json');
  const report=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
  assert.equal(report.unresolved,undefined);
  assert.equal(report.plan.executions[0].runtime,true);
});

test('a question without a mode is listed as auto and reviewed as live, since the visit may end with a live answer',async t=>{
  const {file,root}=await project(t,source('http',first.http+question.replace(', mode: compiled','')));
  const open=await archive(file,root,'open.json');
  const report=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
  assert.deepEqual(report.unresolved,[{scenario:'shop',path:'steps[1]',mode:'auto'}]);
  assert.equal(report.plan.executions[0].runtime,true);
});

test('a compile-on-run step is an open English step and is refused',async t=>{
  const {file,root}=await project(t,source('http',first.http+'      - ai: {mode: compile-on-run, instruction: Check the order}\n'+question));
  const open=await archive(file,root,'open.json');
  await assert.rejects(inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true}),/needs an AI provider to compile/);
});
