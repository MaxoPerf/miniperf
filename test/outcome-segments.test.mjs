// tier: unit
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createRunOutput} from '../dist/run-output.js';
import {loadInspection} from '../dist/inspect.js';
import {validate,inferVersion,minimumVersion} from '../dist/schemas/index.js';
import {summarizeKpiRows} from '../dist/kpi-rows.js';

const base = {schema_version:1,source_kind:'kpi',scenario_id:'scn-0000000001',scenario_ref:'cart',executor:'fixture',timestamp:1,label:'cart',sample_kind:'transaction',step_label:''};
const passed = {outcome:'passed',count:3,rt_hist:{'0':1,'10':2},sum_rt_ms:20,sumsq_rt_ms:200,min_rt_ms:0,max_rt_ms:10};
const assertion = {outcome:'failed_assertion',count:1,rt_hist:{'50':1},sum_rt_ms:50,sumsq_rt_ms:2500,min_rt_ms:50,max_rt_ms:50};
const all = {...base,outcome:'all',count:5,succ:3,fail:2,rt_hist:{'0':1,'10':2,'50':1,'200':1},sum_rt_ms:270,sumsq_rt_ms:42700,min_rt_ms:0,max_rt_ms:200};
const saved = {...all,outcome_segments:[passed]};
const output = async (t,managed) => {
  const dir=await mkdtemp(join(tmpdir(),'saved-wire-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  return {dir,run:await createRunOutput(dir,{},undefined,'runner',true,managed)};
};
const replay = async (run,rows) => {
  for(const row of rows) await run.accept({kind:'replay-aggregate',row,timestamp:1000,evidenceAvailability:'unavailable'});
  await run.finish();
  return (await readFile(run.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
};

test('replay materializes frozen transport and restores a saved report without changing any weighted bin',async t=>{
  const managed=await output(t,true);
  const expanded=await replay(managed.run,[saved]);
  assert.deepEqual(expanded,[all,{...base,...passed}]);
  const local=await output(t,false);
  assert.deepEqual(await replay(local.run,expanded),[saved]);
  const restored=(await loadInspection(local.dir)).aggregate;
  assert.equal(restored.snapshot().count,5);
  assert.deepEqual(restored.snapshot({outcome:'passed'}).rtHist,passed.rt_hist);
  assert.equal(restored.snapshot({outcome:'failed_error_code'}).selectionUnavailable,true);
});

test('old partial independent segments retain their evidence locally and fail an incomplete managed export',async t=>{
  const local=await output(t,false);
  const retained=await replay(local.run,[all,{...base,...passed},{...base,...assertion}]);
  assert.deepEqual(retained,[{...all,outcome_segments:[passed,assertion]}]);
  assert.equal(summarizeKpiRows(retained,{outcome:'failed_assertion'}).count,null);
  assert.equal(summarizeKpiRows(retained,{outcome:'passed'}).p95Ms,10);
  const managed=await output(t,true);
  await assert.rejects(replay(managed.run,retained),/incomplete outcome population/);
  assert.equal(await readFile(managed.run.writer.kpiPath,'utf8'),'');
});

test('the offline version, base schema and semantic validator distinguish corrupt embedded segments',()=>{
  assert.equal(inferVersion('scenario-kpi',saved),'1.1.0');
  assert.equal(minimumVersion('scenario-kpi',all),'1.0.0');
  assert.deepEqual(validate('scenario-kpi','1.0.0',saved),[]);
  assert.deepEqual(validate('scenario-kpi','1.1.0',saved),[]);
  const invalid=[
    {...saved,fail:3}, {...saved,outcome:'passed'}, {...saved,outcome_segments:[passed,passed]},
    {...saved,outcome_segments:[{...passed,runner_id:'other'}]}, {...saved,outcome_segments:[{...passed,count:2}]},
    {...saved,outcome_segments:[{...passed,rt_hist:{'99':3}}]}, {...saved,outcome_segments:[]},
    {...saved,outcome_segments:[{...passed,rt_hist:{'01':3}}]}, {...saved,outcome_segments:[{...passed,sum_rt_ms:800}]},
  ];
  for (const row of invalid) {
    assert.ok(validate('scenario-kpi',inferVersion('scenario-kpi',row),row).length);
    assert.throws(()=>summarizeKpiRows([row]));
  }
  assert.throws(()=>summarizeKpiRows([saved,{...base,...assertion}]),/overlapping/);
});
