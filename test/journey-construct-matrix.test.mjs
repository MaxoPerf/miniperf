// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

// One row per construct. Each row runs a positive project and a negative control that
// differs in exactly one input, and the observable (samples, hits or events) must differ.
async function run(t,scenario,extra={}){
  const root=await mkdtemp(join(process.cwd(),'.construct-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml');
  await writeFile(join(root,'log.mjs'),`import {appendFileSync} from 'node:fs';
export function note(args,{hook}){appendFileSync(new URL('./events',import.meta.url),hook.event+' ');}`);
  await writeFile(file,stringify({...extra,execution:[{scenario:'s',concurrency:1,iterations:1}],scenarios:{s:scenario}}));
  const samples=[];
  const error=await runJourney(file,{directory:join(root,'out'),signal:t.signal,trustTools:true,
    sample:s=>samples.push(s)}).then(()=>undefined,e=>e);
  const events=await readFile(join(root,'events'),'utf8').then(v=>v.trim().split(' '),()=>[]);
  const labels=label=>samples.filter(s=>s.sampleKind==='step'&&s.stepLabel===label).length;
  return {samples,error,events,labels};
}

// feature: stepActions/transaction stepActions/assert
test('transaction reports one transaction sample whose outcome follows its body',async t=>{
  const pass=await run(t,{steps:[{transaction:'Shop',steps:[{assert:'true'}]}]});
  assert.equal(pass.error,undefined);
  assert.deepEqual(pass.samples.filter(s=>s.sampleKind==='transaction').map(s=>[s.label,s.outcome]),[['Shop','passed']]);
  const fail=await run(t,{steps:[{transaction:'Shop',steps:[{assert:'false'}]}]});
  assert.ok(fail.error);
  assert.deepEqual(fail.samples.filter(s=>s.sampleKind==='transaction').map(s=>[s.label,s.outcome]),[['Shop','failed_assertion']]);
});

// feature: stepActions/if
test('branch runs exactly the selected arm and the control selects the other',async t=>{
  const arms=condition=>({steps:[{if:condition,then:[{assert:'true',label:'then'}],else:[{assert:'true',label:'else'}]}]});
  const yes=await run(t,arms('1 == 1'));
  assert.deepEqual([yes.labels('then'),yes.labels('else')],[1,0]);
  const no=await run(t,arms('1 == 2'));
  assert.deepEqual([no.labels('then'),no.labels('else')],[0,1]);
});

// feature: stepActions/repeat
test('repeat runs its body the stated number of times, including zero',async t=>{
  for(const count of [0,1,4]){
    const r=await run(t,{steps:[{repeat:count,steps:[{assert:'true',label:'tick'}]}]});
    assert.equal(r.labels('tick'),count,'repeat '+count);
  }
});

// feature: stepActions/for-each
test('for-each visits every item in order and a failing item stops the loop',async t=>{
  const loop=items=>({steps:[{'for-each':items,as:'item',steps:[{assert:'item.n > 0',label:'item'}]}]});
  const all=await run(t,loop([{n:1},{n:2},{n:3}]));
  assert.equal(all.error,undefined);
  assert.equal(all.labels('item'),3);
  const stop=await run(t,loop([{n:1},{n:0},{n:3}]));
  assert.ok(stop.error);
  assert.equal(stop.labels('item'),2);
});

// feature: stepActions/request
test('retry repeats a status-listed request up to the attempt limit and no further',async t=>{
  const hits=[];
  const server=createServer((req,res)=>{hits.push(req.url);res.writeHead(503).end('busy');});
  await new Promise(done=>server.listen(0,'127.0.0.1',done));
  t.after(()=>{server.closeAllConnections();server.close();});
  const url='http://127.0.0.1:'+server.address().port+'/x';
  const attempt=attempts=>({steps:[{request:{url,...(attempts>1&&{retry:{attempts,delayMs:5,statuses:[503]}})}}]});
  const three=await run(t,attempt(3));
  assert.ok(three.error);
  const total=hits.length;
  assert.equal(total,3);
  hits.length=0;
  const one=await run(t,attempt(1));
  assert.ok(one.error);
  assert.equal(hits.length,1);
});

test('setup and teardown hooks surround the body and teardown still runs after a failure',async t=>{
  const hooks={before:[{call:'log.note'}],teardown:[{call:'log.note'}]};
  const ok=await run(t,{hooks,steps:[{assert:'true'}]},{tools:{log:'./log.mjs'}});
  assert.equal(ok.error,undefined);
  assert.deepEqual(ok.events,['before','teardown']);
  const bad=await run(t,{hooks,steps:[{assert:'false'}]},{tools:{log:'./log.mjs'}});
  assert.ok(bad.error);
  assert.deepEqual(bad.events,['before','teardown']);
  const none=await run(t,{steps:[{assert:'true'}]},{tools:{log:'./log.mjs'}});
  assert.deepEqual(none.events,[]);
});

test('explicit transactions inside a repeat do not create an extra root sample',async t=>{
  // Bug: a repeat around explicit transactions added an implicit transaction.
  // Fix: transaction-only loops retain the explicit samples without an outer sample.
  const tx={transaction:'Shop',steps:[{assert:'true'}]};
  const repeated=await run(t,{steps:[tx,{repeat:5,steps:[tx]}]});
  const copies=await run(t,{steps:Array.from({length:6},()=>tx)});
  for(const r of [repeated,copies]) assert.deepEqual(r.samples.filter(s=>s.sampleKind==='transaction').map(s=>s.label),Array(6).fill('Shop'));
  const mixed=await run(t,{steps:[tx,{repeat:1,steps:[{assert:'true'}]}]});
  assert.deepEqual(mixed.samples.filter(s=>s.sampleKind==='transaction').map(s=>s.label),['Shop','s']);
  const empty=await run(t,{steps:[{repeat:0,steps:[tx]}]});
  assert.deepEqual(empty.samples.filter(s=>s.sampleKind==='transaction').map(s=>s.label),['s']);
});
