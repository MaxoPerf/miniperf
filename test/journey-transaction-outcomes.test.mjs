// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {stringify} from 'yaml';
import {runJourney} from '@maxoperf/miniperf';

// Transaction rows in journey-outcomes.jsonl carry the verdicts a duration histogram cannot:
// a transaction that never ran is skipped, a stopped one is timed_out or uncertain.
async function run(t,steps){
  const root=await mkdtemp(join(process.cwd(),'.txn-outcome-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const file=join(root,'miniperf.yaml'),directory=join(root,'out');
  await writeFile(join(root,'slow.mjs'),'export async function hold(){await new Promise(done=>setTimeout(done,3000));}');
  await writeFile(file,stringify({tools:{slow:{module:'./slow.mjs',timeoutMs:200}},
    execution:[{scenario:'s',concurrency:1,iterations:1}],scenarios:{s:{steps}}}));
  const samples=[];
  const error=await runJourney(file,{directory,signal:t.signal,trustTools:true,sample:s=>samples.push(s)})
    .then(()=>undefined,e=>e);
  const rows=(await readFile(join(directory,'journey-outcomes.jsonl'),'utf8').catch(()=>'')).trim().split('\n')
    .filter(Boolean).map(line=>JSON.parse(line));
  return {error,samples,transactions:rows.filter(r=>r.sampleKind==='transaction').map(r=>[r.position,r.outcome])};
}

test('a transaction after a failed step is recorded skipped and never measured',async t=>{
  const r=await run(t,[{assert:'false'},{transaction:'Later',steps:[{assert:'true'}]}]);
  assert.ok(r.error);
  assert.deepEqual(r.transactions,[['2','skipped']]);
  assert.deepEqual(r.samples.filter(s=>s.sampleKind==='transaction'&&s.label==='Later'),[]);
  const ok=await run(t,[{assert:'true'},{transaction:'Later',steps:[{assert:'true'}]}]);
  assert.equal(ok.error,undefined);
  assert.deepEqual(ok.transactions,[]);
});

test('a transaction stopped by its wait deadline is recorded timed_out',async t=>{
  const r=await run(t,[{transaction:'Wait',steps:[{await:{variable:'shared.never',timeoutMs:100}}]}]);
  assert.ok(r.error);
  assert.deepEqual(r.transactions,[['1','timed_out']]);
  assert.equal(r.samples.find(s=>s.sampleKind==='transaction').error.code,'TIMED_OUT');
});

test('a transaction whose tool hit its deadline is recorded uncertain',async t=>{
  const r=await run(t,[{transaction:'Charge',steps:[{call:'slow.hold'}]}]);
  assert.ok(r.error);
  assert.deepEqual(r.transactions,[['1','uncertain']]);
  assert.equal(r.samples.find(s=>s.sampleKind==='transaction').error.code,'UNCERTAIN');
});
