// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createSignalClient} from '../dist/services/monitor-signals.js';

const kind='orders:lag';
async function once(result,extra={}) {
  const rows=[],gaps=[];
  const client=createSignalClient(kind,{label:'queue',metric:'lag',unit:'milliseconds',interval:'1h',timeout:'1s',...extra},{
    monitorSources:{[kind]:{create:()=>async()=>result}},monitorPermissions:[kind],artifactsDir:'.',
    onMonitoring:row=>rows.push(row),onMonitoringGap:(s,m,reason)=>gaps.push(reason),warning:()=>{}
  });
  const context={signal:new AbortController().signal,reportFailure:e=>{throw e;}};
  await client.prepare(context);
  await client.startup(context);
  await client.shutdown(context);
  return {rows,gaps};
}
const now=()=>Date.now()/1000;

test('a plugin observation carries its own timestamp, unit and labels',async()=>{
  const ts=now()-2;
  const {rows,gaps}=await once([
    {value:3,ts,unit:'seconds',labels:{region:'eu',az:'a'}},
    {value:4,labels:{region:'us',az:'b'}}
  ]);
  assert.deepEqual(gaps,[]);
  assert.deepEqual(rows.map(r=>[r.metric,r.value,r.unit]),[['lag{az=a;region=eu}',3,'seconds'],['lag{az=b;region=us}',4,'milliseconds']]);
  assert.equal(rows[0].ts,ts);
  assert.ok(rows[1].ts>=ts);
});

test('a single observation object keeps the configured unit',async()=>{
  const {rows}=await once({value:7});
  assert.deepEqual(rows.map(r=>[r.metric,r.value,r.unit]),[['lag',7,'milliseconds']]);
});

for(const [name,result,reason] of [
  ['stale quality',{value:1,quality:'stale'},'stale'],
  ['partial quality',{value:1,quality:'partial'},'partial'],
  ['timestamp in the future',{value:1,ts:now()+600},'clock-skew'],
  ['timestamp older than two intervals',{value:1,ts:now()-3*3600},'stale'],
  ['unknown quality',{value:1,quality:'great'},'malformed'],
  ['unknown unit',{value:1,unit:'furlongs'},'malformed'],
  ['non-finite value',{value:NaN},'malformed'],
  ['non-numeric timestamp',{value:1,ts:'now'},'malformed'],
  ['unsafe label',{value:1,labels:{region:'a b'}},'malformed'],
  ['duplicate series',[{value:1,labels:{a:'x'}},{value:2,labels:{a:'x'}}],'malformed'],
  ['empty list',[],'malformed']
]) test('a plugin '+name+' is a gap and never a value',async()=>{
  const {rows,gaps}=await once(result);
  assert.deepEqual(rows,[]);
  assert.deepEqual(gaps,[reason]);
});
