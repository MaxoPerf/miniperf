// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, appendFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createReplayReader, replayExecutors } from '../dist/executors/replay.js';
const temp=t=>{const dir=mkdtempSync(join(tmpdir(),'replay-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir};
const ctx=events=>({signal:new AbortController().signal,emit:async e=>events.push(e),reportFailure(){}});
const config=(dir,file,extra={})=>({projectDir:dir,scenarioId:'scn-0000000001',scenarioName:'cart',scenario:{},'data-file':file,...extra});
test('CSV JTL preserves actual statuses, timing and partial quoted records',async t=>{
 const dir=temp(t),path=join(dir,'in.jtl');writeFileSync(path,'timeStamp,elapsed,label,responseCode,responseMessage,success,bytes\n1000,25,"hello, world",200,OK,true,12\n2000,31,bad,503,"service');
 const events=[], reader=createReplayReader(config(dir,'in.jtl')); await reader.poll(ctx(events)); assert.equal(events.length,1); assert.equal(events[0].label,'hello, world'); assert.equal(events[0].timestampMs,1000); assert.equal(events[0].elapsedMs,25);
 appendFileSync(path,' down",false,9\n'); await reader.poll(ctx(events)); assert.equal(events[1].outcome,'failed_error_code'); assert.equal(events[1].failureObserved,true); assert.equal(events[1].error.message,'service down'); assert.equal(events[1].evidenceAvailability,'unavailable');
});
test('a failed JTL row with no failure message stays an HTTP error with its status',async t=>{
 const dir=temp(t), events=[]; writeFileSync(join(dir,'in.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success,failureMessage\n1000,25,checkout-path,503,Service Unavailable,false,\n');
 await createReplayReader(config(dir,'in.jtl')).poll(ctx(events),true); assert.equal(events[0].outcome,'failed_error_code'); assert.equal(events[0].error.message,'Service Unavailable'); assert.equal(events[0].error.code,'503');
});
test('replays XML JTL assertions and ab unclassified status faithfully',async t=>{
 const dir=temp(t), events=[]; writeFileSync(join(dir,'x.xml'),'<?xml version="1.0"?><testResults><httpSample t="30" ts="1000" s="false" lb="cart &amp; pay" rc="200" rm="OK"><assertionResult><failure>true</failure><failureMessage>missing</failureMessage></assertionResult></httpSample></testResults>');
 await createReplayReader(config(dir,'x.xml')).poll(ctx(events),true); assert.equal(events[0].label,'cart & pay'); assert.equal(events[0].outcome,'failed_assertion'); assert.equal(events[0].error.message,'missing');
 writeFileSync(join(dir,'a.tsv'),'starttime\tseconds\tctime\tdtime\tttime\twait\nignored\t1700000000\t10\t20\t30\t20\n'); const ab=[]; await createReplayReader(config(dir,'a.tsv')).poll(ctx(ab),true); assert.equal(ab[0].kind,'replay-unclassified'); assert.equal(ab[0].elapsedMs,30); assert.equal(ab[0].timestampMs,1700000000000);
});
test('Gatling requests and aggregate LDJSON retain measured populations',async t=>{
 const dir=temp(t), events=[];writeFileSync(join(dir,'g.log'),'RUN\tfixture\t\tfixture\t1700000000000\t \t3.5.1\nREQUEST\t\tget\t1700000000000\t1700000000123\tKO\tstatus found 503\n'); await createReplayReader(config(dir,'g.log')).poll(ctx(events),true); assert.equal(events[0].elapsedMs,123);assert.equal(events[0].timestampMs,1700000000123);assert.equal(events[0].outcome,'failed_error_code');assert.equal(events[0].failureObserved,true);
 const row={schema_version:1,source_kind:'kpi',timestamp:1700000000,scenario_id:'s',scenario_ref:'cart',executor:'jmeter',label:'get',sample_kind:'transaction',outcome:'passed',count:3,sum_rt_ms:12,sumsq_rt_ms:66,min_rt_ms:1,max_rt_ms:7,rt_hist:{'1':1,'4':1,'7':1}}; writeFileSync(join(dir,'k.ldjson'),JSON.stringify(row)+'\n');const agg=[];await createReplayReader(config(dir,'k.ldjson')).poll(ctx(agg),true);assert.equal(agg.length,1);assert.equal(agg[0].kind,'replay-aggregate');assert.deepEqual(agg[0].row.rt_hist,{'1':1,'4':1,'7':1});
});
test('detects rotation, preserves partial lines, awaits backpressure, and exposes executor',async t=>{
 const dir=temp(t), file=join(dir,'x.csv'); const header='timeStamp,elapsed,label,responseCode,responseMessage,success\n';writeFileSync(file,header+'1000,2,first,200,OK,true\n');const events=[],reader=createReplayReader(config(dir,'x.csv'));await reader.poll(ctx(events));renameSync(file,file+'.old');writeFileSync(file,header+'2000,3,second,200,OK,true\n');await reader.poll(ctx(events));assert.deepEqual(events.map(x=>x.label),['first','second']);assert.ok(replayExecutors['external-results-loader']);
});

test('a failure without an assertion message is an error, not an unknown verdict',async t=>{
 const dir=temp(t), events=[]; writeFileSync(join(dir,'x.csv'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,3,check,200,content mismatch,false\n');await createReplayReader(config(dir,'x.csv')).poll(ctx(events),true);assert.equal(events[0].outcome,'failed_error_code');assert.equal(events[0].failureObserved,true);
});
test('preserves backpressure and rejects malformed, missing or unsupported data',async t=>{
 const dir=temp(t), path=join(dir,'x.csv');writeFileSync(path,'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,3,a,200,ok,true\n2000,4,b,200,ok,true\n');const events=[];let release, started;const blocked=new Promise(r=>release=r), first=new Promise(r=>started=r), context=ctx(events);context.emit=async e=>{events.push(e);if(events.length===1){started();await blocked}};const pending=createReplayReader(config(dir,'x.csv')).poll(context,true);await first;assert.equal(events.length,1);release();await pending;assert.equal(events.length,2);
 writeFileSync(join(dir,'unknown'),'nonsense\n');await assert.rejects(createReplayReader(config(dir,'unknown')).poll(ctx([]),true),/Unsupported/);await assert.rejects(createReplayReader(config(dir,'missing')).poll(ctx([]),true),/ENOENT/);
});

test('pause, pacing and abort affect ingestion rather than the historical workload',async t=>{
 const dir=temp(t);writeFileSync(join(dir,'x.csv'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,3,a,200,ok,true\n');const events=[],reader=createReplayReader(config(dir,'x.csv'));reader.pause();await reader.poll(ctx(events));assert.equal(events.length,0);reader.resume();reader.setPace(1000);const controller=new AbortController();const context={...ctx(events),signal:controller.signal};const run=reader.poll(context);setTimeout(()=>controller.abort(new Error('cancelled')),10);await assert.rejects(run,/cancelled/);assert.equal(events.length,0);
});
test('missing historical success marker stays unknown',async t=>{
 const dir=temp(t),events=[];writeFileSync(join(dir,'x.csv'),'timeStamp,elapsed,label\n1000,2,old\n');await createReplayReader(config(dir,'x.csv')).poll(ctx(events),true);assert.equal(events[0].kind,'replay-unclassified');assert.equal(events[0].outcomeAvailability,'unavailable');
});

// feature: executors/external-results-loader workloadKeys/data-file-pattern
test('execution pattern supersedes scenario file and waits for the lexical last match',async t=>{
  const dir=temp(t),events=[];
  const csv=label=>'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,3,'+label+',200,OK,true\n';
  writeFileSync(join(dir,'stale.csv'),csv('stale'));
  const reader=createReplayReader(config(dir,undefined,{scenario:{'data-file':'stale.csv'},'data-file-pattern':'run-*.csv'}));
  await reader.poll(ctx(events));
  assert.deepEqual(events,[]);
  writeFileSync(join(dir,'run-01.csv'),csv('earlier'));
  writeFileSync(join(dir,'run-02.csv'),'');
  await reader.poll(ctx(events));
  assert.deepEqual(events,[]);
  appendFileSync(join(dir,'run-02.csv'),csv('latest'));
  await reader.poll(ctx(events),true);
  assert.deepEqual(events.map(x=>x.label),['latest']);
});

// feature: workloadKeys/data-file workloadKeys/wait-for-file
test('missing file and unmatched glob have bounded waits independent of results timeout',async t=>{
  t.mock.timers.enable({apis:['Date'],now:1000});
  const dir=temp(t);
  for(const source of [{'data-file':'missing.csv'},{'data-file-pattern':'missing-*.csv'}]){
    const loader=replayExecutors['external-results-loader'].create(config(dir,undefined,{
      ...source,tail:true,'results-timeout':'10ms','wait-for-file':'500ms',
    }));
    const context=ctx([]);
    t.mock.timers.tick(100);
    assert.equal(await loader.check(context),false);
    t.mock.timers.tick(401);
    await assert.rejects(loader.check(context),/wait-for-file timeout/);
  }
});

// feature: workloadKeys/errors-file
test('a glob cannot select the errors sidecar as the main replay source',async t=>{
  const dir=temp(t);
  writeFileSync(join(dir,'side.xml'),'<testResults/>');
  const source=config(dir,undefined,{'data-file-pattern':'*.xml','errors-file':'side.xml'});
  await assert.rejects(createReplayReader(source).poll(ctx([]),true),/errors-file must differ/);
  assert.throws(()=>createReplayReader({...source,'data-file-pattern':'  '}),/Replay requires/);
});

test('a Gatling KO has a known verdict, so the saved report stays exportable',async t=>{
 const dir=temp(t),events=[];const ko=(at,message)=>'REQUEST\t\tget\t'+at+'\t'+(at+10)+'\tKO\t'+message+'\n';
 writeFileSync(join(dir,'g.log'),'RUN\tfixture\t\tfixture\t1700000000000\t \t3.5.1\n'+ko(1700000000000,'status.find.in([200, 209], 304), found 503')+ko(1700000000100,'bodyString.find.is(ok), but actually found no')+ko(1700000000200,'j.n.ConnectException: Connection refused'));
 await createReplayReader(config(dir,'g.log')).poll(ctx(events),true);
 assert.deepEqual(events.map(e=>[e.kind,e.outcome,e.responseCode,e.failureObserved]),[['observation','failed_error_code','503',true],['observation','failed_assertion',undefined,true],['observation','failed_error_code',undefined,true]]);
});

test('the implicit Gatling status check is an error in every pinned spelling',async t=>{
 const dir=temp(t), events=[];
 const hashed='200,304,201,202,203,204,205,206,207,208,209', ordered='200,201,202,203,204,205,206,207,208,209,304';
 const cases=[
  ['status.find.in([200, 209], 304), found 503','failed_error_code','503'],
  ['status.find.in([200, 209], 304), but actually found 500','failed_error_code','500'],
  [`status.find.in(${hashed}), but actually found 400`,'failed_error_code','400'],
  [`status.find.in(${ordered}), found 500`,'failed_error_code','500'],
  [`status.find.in(${hashed}), found 404;status.find.in([200, 209], 304), found 503`,'failed_error_code','404'],
  // Any other list was authored by the user, so it stays an assertion.
  ['status.find.in(200,201), but actually found 500','failed_assertion','500'],
  [`status.find.in(${ordered},404), found 500`,'failed_assertion','500'],
  ['status.find.in(200,209,304), found 503','failed_assertion','503'],
  // Gatling reports only the custom name of a renamed check.
  ['my named check, found nothing','failed_error_code',undefined],
 ];
 writeFileSync(join(dir,'g.log'),'RUN\tfixture\t\tfixture\t1700000000000\t \t3.9.5\n'+cases.map(([message],i)=>`REQUEST\t\tget\t${1700000000000+i}\t${1700000000010+i}\tKO\t${message}\n`).join(''));
 await createReplayReader(config(dir,'g.log')).poll(ctx(events),true);
 assert.deepEqual(events.map(e=>[e.error.message,e.outcome,e.responseCode]),cases);
});

test('an empty stream ends on the final poll with no observation',async t=>{
 const dir=temp(t),events=[];writeFileSync(join(dir,'x.csv'),'');await createReplayReader(config(dir,'x.csv')).poll(ctx(events),true);assert.deepEqual(events,[]);
});
