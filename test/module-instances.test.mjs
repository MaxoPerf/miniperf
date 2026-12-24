// tier: unit
import test from 'node:test';
import assert from 'node:assert/strict';
import {compilePlan} from '../dist/plan.js';
import {resolveBuiltinPlan} from '../dist/session.js';
import {workloadKeys} from '../dist/workload-keys.js';

const services=['install-checker','virtual-display','jmx-rampup','monitoring'];
const reporting=['console','influxdb-reporter','maxoperf'];
for(const [kind,names] of Object.entries({services,reporting})) {
  for(const module of names)test(module+' merges repeated instances before checking placement',()=>{
    const config=workloadKeys({[kind]:[
      {module,runAt:'cloud',nested:{channels:['first'],left:1},setting:'first'},
      {module,'run-at':'local',nested:{channels:['second'],right:2},setting:'last'}
    ]});
    const plan=compilePlan(config);
    const original=structuredClone(plan);
    const warnings=[];
    const resolved=resolveBuiltinPlan(plan,config,message=>warnings.push(message));
    assert.deepEqual(warnings,[`Merged repeated ${module} declarations for one configured alias in ${kind}`]);
    assert.deepEqual(resolved[kind],[{module,__sourceModule:module,'run-at':'local',
      nested:{channels:['first','second'],left:1,right:2},setting:'last'}]);
    assert.deepEqual(plan,original);
    assert.equal(resolveBuiltinPlan(resolved,config),resolved);
    assert.throws(()=>workloadKeys({[kind]:[{module,runAt:'local','run-at':'local'}]}),/not both/);
  });
}

test('different configured aliases, repeated ordinary modules and plugin options retain identity',()=>{
  const config={modules:{metrics:{class:'vendor.modules.influxdb_reporter.InfluxdbStatusReporter'}},
    services:['shellexec','shellexec',{module:'tools:custom',runAt:'payload'},'tools:custom'],
    reporting:['metrics','final-stats','influxdb-reporter','final-stats',{module:'metrics',sendData:false}]};
  const plan=resolveBuiltinPlan(compilePlan(config),config);
  assert.deepEqual(plan.reporting.map(r=>r.__sourceModule),['metrics','final-stats','influxdb-reporter','final-stats']);
  assert.equal(plan.reporting[0]['send-data'],false);
  assert.equal(plan.reporting[2]['send-data'],undefined);
  assert.equal(plan.services.length,4);
  assert.equal(plan.services[2].runAt,'payload');
});

// feature: toolKeys/module modules/console
test('the last placement can exclude the merged console without restoring the implicit console',()=>{
  const config={reporting:['console',{module:'console',runAt:'cloud'}]};
  const plan=resolveBuiltinPlan(compilePlan(config),config);
  assert.deepEqual(plan.reporting,[]);
  assert.equal(plan.consoleReporterExcluded,true);
});

test('one marked service merges in place and the installer registry invokes only registered hooks',async()=>{
  const {createBuiltinService,ToolCheckComplete}=await import('../dist/services.js');
  const config={
    modules:{alias:{class:'vendor.modules.monitoring.Monitoring'}},
    services:['monitoring','shellexec','alias','monitoring','shellexec'].map((module,i)=>
      ({module,latest:i+1,nested:{items:[i+1]}}))
  };
  const instances=resolveBuiltinPlan(compilePlan(config),config).services.map(
    ({__sourceModule,module,...options})=>({module:__sourceModule,...options}));
  const installers=[];
  const checker=createBuiltinService('install-checker',{},{
    moduleSettings:{offline:true},installTools:{},toolSettings:{plain:{}},output:()=>{},
    installers:new Map([['fixture:helper',{install(_,ctx){
      assert.equal(ctx.offline,true);
      installers.push('fixture:helper');
    }}]])
  });
  await assert.rejects(checker.prepare({signal:new AbortController().signal}),ToolCheckComplete);
  assert.deepEqual(installers,['fixture:helper']);
  assert.deepEqual(instances.map(row=>[row.module,row.latest,row.nested.items]),[
    ['monitoring',4,[1,4]],['shellexec',2,[2]],['alias',3,[3]],['shellexec',5,[5]]
  ]);
  if(process.env.MINIPERF_INSTANCE_RECEIPT){
    const {writeFile}=await import('node:fs/promises');
    await writeFile(process.env.MINIPERF_INSTANCE_RECEIPT,JSON.stringify({instances,installers}));
  }
});
