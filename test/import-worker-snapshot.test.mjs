// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import * as sdk from '@maxoperf/miniperf';
import {replayExecutors} from '../dist/executors/replay.js';

const delta=second=>JSON.stringify({kind:'worker',worker:'private-node',users:2,errors:{},stats:[{
  method:'GET',name:'books',num_requests:3,num_failures:0,num_none_requests:0,num_reqs_per_sec:{[second]:3},
  num_fail_per_sec:{},total_response_time:70,total_content_length:40,
}]});
const one=delta(1700000000);

test('SDK exposes aggregate-only reports separately from individual Locust request formats',async t=>{
  const formats=sdk.replayFormats();
  assert.ok(formats.explicit.includes('locust-workers'));
  assert.ok(formats.manifest.aggregateFormats.includes('locust-workers'));
  assert.ok(!formats.snapshots.formats.includes('locust-workers'));
  const rows=await sdk.readLocustWorkers(Buffer.from(one+'\r\n'+one),'shop','cart',t.signal);
  assert.equal(rows.length,1);
  const [{kind,row}]=rows;
  assert.equal(kind,'replay-aggregate');
  assert.equal(row.count,6);
  assert.equal(row.scenario_ref,'cart');
  assert.equal(row.concurrency,2);
  assert.equal(row.sum_rt_ms,140);
  assert.doesNotMatch(JSON.stringify(rows),/private-node/);
});

test('completed worker inputs fail before emitting any earlier statistics',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'locust-offline-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const create=(options={})=>replayExecutors['external-results-loader'].create({
    scenarioId:'cart',projectDir:dir,'data-format':'locust-workers','data-file':'stats',...options,
  });
  for(const settings of [{tail:true},{'errors-file':'x'},{'data-file-pattern':'*'},{'phantom-full-log':'detail'}])
    assert.throws(()=>create(settings),/completed data-file/);
  const events=[];
  for(const bad of ['{"private":','{"kind":"request"}','{"kind":"worker","stats":[]}',
    one.replace('"users":2','"users":0,"users":2'),Buffer.from([0xff])]){
    await writeFile(join(dir,'stats'),Buffer.concat([Buffer.from(one+'\n'),Buffer.from(bad)]));
    await assert.rejects(create().check({signal:t.signal,emit:async e=>events.push(e)}),
      error=>/line 2/.test(error.message)&&!error.message.includes('private'));
    assert.deepEqual(events,[]);
  }
});

test('aborting worker aggregation stops a large input before publication',async()=>{
  const controller=new AbortController();
  const data=Buffer.from((one+'\n').repeat(3000));
  setImmediate(()=>controller.abort());
  await assert.rejects(sdk.readLocustWorkers(data,'cart',undefined,controller.signal),{name:'AbortError'});
});
