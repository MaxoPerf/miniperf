// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createMonitoringService} from '../dist/services/monitoring.js';

const kind='q:read';
function run(values,derived,extra={}) {
  const rows=[],gaps=[];
  const service=createMonitoringService({
    [kind]:[
      {label:'queue',metric:'in',which:0,unit:'count',interval:'1h',timeout:'1s'},
      {label:'queue',metric:'out',which:1,unit:'count',interval:'1h',timeout:'1s'}
    ],
    derived
  },{
    monitorSources:{[kind]:{create:({which})=>async()=>values[which]}},
    monitorPermissions:[kind],artifactsDir:'.',warning:()=>{},
    onMonitoring:row=>rows.push([row.source,row.metric,row.value,row.unit]),
    onMonitoringGap:(s,m,r)=>gaps.push([s,m,r]),...extra
  });
  return {service,rows,gaps};
}
const ctx=()=>({signal:new AbortController().signal,reportFailure:e=>{throw e;}});
const rule=(op)=>[{label:'queue',metric:'d',op,unit:op==='ratio'?'ratio':'count',of:[{source:'queue',metric:'in'},{source:'queue',metric:'out'}]}];

for(const op of ['difference','sum','ratio']) test('derived '+op+' is computed from both current inputs and reported as its own signal',async()=>{
  const {service,rows}=run([10,4],rule(op));
  const c=ctx();
  await service.prepare(c);await service.startup(c);await service.shutdown(c);
  const derived=rows.filter(r=>r[1]==='d');
  assert.equal(derived.length,1);
  assert.equal(derived[0][3],op==='ratio'?'ratio':'count');
  assert.equal(derived[0][2],{difference:6,sum:14,ratio:2.5}[op]);
});

test('a zero divisor is a gap, never a value',async()=>{
  const {service,rows,gaps}=run([10,0],rule('ratio'));
  const c=ctx();
  await service.prepare(c);await service.startup(c);await service.shutdown(c);
  assert.deepEqual(rows.filter(r=>r[1]==='d'),[]);
  assert.deepEqual(gaps.filter(g=>g[1]==='d'),[['queue','d','malformed']]);
});

test('a failing input invalidates the derived signal instead of reusing its last value',async()=>{
  const {service,rows,gaps}=run([10,Number.NaN],rule('difference'));
  const c=ctx();
  await service.prepare(c);await service.startup(c);await service.shutdown(c);
  assert.deepEqual(rows.filter(r=>r[1]==='d'),[]);
  assert.ok(gaps.some(g=>g[1]==='out'));
  assert.deepEqual(gaps.filter(g=>g[1]==='d'),[['queue','d','missing']]);
});

test('a malformed derived declaration is rejected before any source opens',()=>{
  assert.throws(()=>run([1],[{label:'x',metric:'y',op:'power',unit:'count',of:[]}]),/Invalid derived/);
  assert.throws(()=>run([1],[{label:'x',metric:'y',op:'sum',unit:'count',of:[{source:'a',metric:'b'}]}]),/Invalid derived/);
});
