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
const refresh=executor=>executor==='http'?'        refresh: {url: "http://127.0.0.1:9/status"}\n':'';
const forms={
  question,
  switch:'      - switch: {ai: Which state is shown?, mode: compiled}\n        cases:\n          open: []\n          closed: []\n',
  choices:'      - decide: {ai: Which state is shown?, choices: [open, closed], mode: compiled}\n        save: state\n',
  while:executor=>'      - while: {ai: Is there more?, mode: compiled}\n        maxAttempts: 2\n        timeout: 4s\n'+refresh(executor)+'        steps:\n  '+first[executor].replace('      - ','        - ',1),
  until:executor=>'      - repeat: 2\n        until: {ai: Is it done?, mode: compiled}\n        timeout: 10s\n        interval: 10ms\n'+refresh(executor)+'        do:\n  '+first[executor].replace('      - ','        - ',1),
  waitFor:executor=>'      - waitFor: {ai: Is it ready?, mode: compiled, timeout: 2s, maxAttempts: 2'+(executor==='http'?', refresh: {url: "http://127.0.0.1:9/status"}':'')+'}\n'
};
const first={http:'      - request: {url: "http://127.0.0.1:9/status"}\n',journey:'      - go: http://127.0.0.1:9/\n'};
const source=(executor,steps)=>'version: 1\nexecution:\n  - {scenario: shop, executor: '+executor+', concurrency: 1, iterations: 1}\nscenarios:\n  shop:\n    steps:\n'+steps;
const compileProvider={compile:async()=>{throw Error('unexpected action');},
  // The same rule shape a provider gives: one case per choice, or the one case "true".
  compilePredicate:async request=>({kind:'compiled',predicate:{version:request.domain==='http'?1:2,domain:request.domain,
    cases:(request.labels??[true]).map((value,index)=>({test:request.domain==='http'?{kind:'status',equals:200+index}:{kind:'page',field:'url',op:'contains',text:'/'+index},value}))}})};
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
  for(const [form,text] of Object.entries(forms)){
    const body=typeof text==='function'?text(executor):text;
    for(const [label,steps] of [['alone',first[executor]+body],['beside a live step',first[executor]+live+body]]){
      test(executor+': a '+form+' question '+label+' without a lock is reviewed like the compiled source, plus the unresolved list',async t=>{
        const {file,root}=await project(t,source(executor,steps));
        const open=await archive(file,root,'open.json');
        const report=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
        assert.equal(report.unresolved.length,1);
        assert.equal(report.unresolved[0].mode,'compiled');
        await compileJourney(file,{signal:signal(),compileProvider});
        const done=await archive(file,root,'done.json');
        const compiled=await inspectForRuntimeBroker(done.out,done.revision,signal());
        assert.deepEqual(report.plan,compiled.plan);
        assert.deepEqual(report.runtimeNodes,compiled.runtimeNodes);
        assert.equal(compiled.unresolved,undefined);
      });
    }
  }
}

test('open sentences of a page scenario are reviewed without a provider or a page, and listed as unresolved',async t=>{
  const {file,root}=await project(t,source('journey',first.journey+'      - Click the buy button\n      - ai: Check that the cart shows two items\n      - ai: Read the price\n        save: price\n'+question));
  const open=await archive(file,root,'open.json');
  const report=await inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true});
  assert.deepEqual(report.unresolved.map(row=>[row.path,row.mode]),[1,2,3,4].map(i=>['steps['+i+']',i===4?'compiled':'auto']));
  assert.equal(report.plan.executions[0].browser,true);
  assert.equal(report.plan.executions[0].runtime,false);
});

test('an open sentence of an API scenario is refused with the compile command, with or without a question beside it',async t=>{
  const {file,root}=await project(t,source('http',first.http+'      - ai: Create an order for two mugs\n'+question));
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

test('a compile-on-run step of an API scenario is refused',async t=>{
  const {file,root}=await project(t,source('http',first.http+'      - ai: {mode: compile-on-run, instruction: Check the order}\n'+question));
  const open=await archive(file,root,'open.json');
  await assert.rejects(inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true}),/needs an AI provider to compile/);
});

test('a compile-on-run step of a page scenario is refused, as its frozen copy needs a lock',async t=>{
  const {file,root}=await project(t,source('journey',first.journey+'      - ai: {mode: compile-on-run, instruction: Click the buy button}\n'));
  const open=await archive(file,root,'open.json');
  await assert.rejects(inspectForRuntimeBroker(open.out,open.revision,signal(),{allowOpen:true}));
});
