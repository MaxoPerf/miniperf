// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSignalClient} from '../dist/services/monitor-signals.js';

const kind='orders:lag';
async function once(result) {
  const rows=[],gaps=[],health=[];
  const client=createSignalClient(kind,{label:'queue',metric:'lag',unit:'milliseconds',interval:'1h',timeout:'1s'},{
    monitorSources:{[kind]:{create:()=>async()=>result}},monitorPermissions:[kind],artifactsDir:'.',
    onMonitoring:row=>rows.push(row),onMonitoringGap:(s,m,reason)=>gaps.push(reason),
    onMonitorHealth:h=>health.push(h),warning:()=>{}
  });
  const context={signal:new AbortController().signal,reportFailure:e=>{throw e;}};
  await client.prepare(context);
  await client.startup(context);
  await client.shutdown(context);
  return {rows,gaps,health};
}
const now=()=>Date.now()/1000;

test('a future timestamp beyond the tolerated skew is a distinct clock-skew gap, counted on health',async()=>{
  const {rows,gaps,health}=await once([{value:1,ts:now()+600}]);
  assert.deepEqual(rows,[]);
  assert.deepEqual(gaps,['clock-skew']);
  assert.equal(health[0].clockSkew,1);
  assert.equal(health[0].failed,1);
});

test('a timestamp within the tolerated skew is accepted, not a gap',async()=>{
  const ts=now()+4;
  const {rows,gaps,health}=await once([{value:1,ts}]);
  assert.deepEqual(gaps,[]);
  assert.equal(rows[0]?.ts,ts);
  assert.equal(health[0].clockSkew,undefined);
});

test('an old timestamp is a stale gap, not clock-skew, and does not count as clock skew',async()=>{
  const {gaps,health}=await once([{value:1,ts:now()-3*3600}]);
  assert.deepEqual(gaps,['stale']);
  assert.equal(health[0].clockSkew,undefined);
});
