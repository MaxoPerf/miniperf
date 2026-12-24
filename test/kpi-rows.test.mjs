// tier: unit
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { summarizeKpiRows } from '../dist/kpi-rows.js';
const row=(outcome,count,hist,sum,sumsq,extra={})=>({source_kind:'kpi',timestamp:1,scenario_id:'s',scenario_ref:'r',executor:'x',label:'checkout',sample_kind:'transaction',outcome,count,rt_hist:hist,sum_rt_ms:sum,sumsq_rt_ms:sumsq,min_rt_ms:10,max_rt_ms:1000,...extra});
const all=row('all',20,{'10':19,'1000':1},1190,1001900);
const pass=row('passed',19,{'10':19},190,1900);
const fail=row('failed_error_code',1,{'1000':1},1000,1000000);
test('blended and outcome rows are reconciled exactly once',()=>{
 const s=summarizeKpiRows([all,pass,fail]);
 assert.equal(s.count,20); assert.equal(s.p95Ms,10); assert.equal(s.p99Ms,1000);
 assert.equal(s.sumRtMs,1190); assert.equal(s.sumsqRtMs,1001900);
 assert.equal(s.outcomes.failed_error_code,1); assert.equal(s.segmentation,'available');
 const selected=summarizeKpiRows([all,pass,fail],{outcome:'passed'});
 assert.equal(selected.count,19); assert.equal(selected.sumRtMs,190);
});
test('all-only historical rows never invent outcome breakdown',()=>{
 const s=summarizeKpiRows([all]); assert.equal(s.count,20); assert.equal(s.outcomes,null); assert.equal(s.segmentation,'unavailable');
 const selected=summarizeKpiRows([all],{outcome:'passed'}); assert.equal(selected.count,null); assert.equal(selected.segmentation,'unavailable');
});
test('rejects mismatched blended rows and suppresses partial histogram claims',()=>{
 assert.throws(()=>summarizeKpiRows([all,{...pass,count:18},fail]),/inconsistent/);
 const s=summarizeKpiRows([{...all,rt_hist:undefined}]);
 assert.equal(s.count,20); assert.equal(s.rtHist,null); assert.equal(s.p95Ms,null);
});
test('avoids combined rollup double count and respects label and tier',()=>{
 const combined={...all,label:'COMBINED'};
 const step={...pass,sample_kind:'step',step_label:'pay'};
 assert.equal(summarizeKpiRows([combined,all,step]).count,20);
 assert.equal(summarizeKpiRows([combined,all,step],{sampleKind:'step'}).count,19);
 assert.equal(summarizeKpiRows([combined,all],{label:'checkout'}).count,20);
});

test('isolates partitions and refuses missing segmentation for filtered population',()=>{
 const second={...all,runner_id:'b',timestamp:2};
 const first=[all,pass,fail].map(r=>({...r,runner_id:'a'}));
 const aggregate=summarizeKpiRows([...first,second]);
 assert.equal(aggregate.count,40); assert.equal(aggregate.segmentation,'unavailable');
 assert.equal(summarizeKpiRows([...first,second],{outcome:'passed'}).count,null);
 assert.equal(summarizeKpiRows([...first,second],{outcome:'passed',toMs:2000}).count,19);
});
