// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {consolidatorPercentiles,defaultPercentiles,histogramPercentiles,percentileKey} from '../dist/consolidator-percentiles.js';
import {ResultAggregator} from '../dist/results.js';
import {CriteriaEvaluator} from '../dist/criteria.js';
// integration feature: modules/consolidator
test('consolidation prepares sorted unique levels on the selected instance and preserves fractional precision',()=>{
  const config={settings:{aggregator:'custom'},modules:{custom:{class:'vendor.modules.aggregator.ConsolidatingAggregator',percentiles:[99.95,37.51,37.5,37.5,100]}}};
  assert.deepEqual(consolidatorPercentiles(config,true),[37.5,37.51,99.95,100]);
  assert.deepEqual(config.modules.custom.percentiles,[37.5,37.51,99.95,100]);
  assert.deepEqual(consolidatorPercentiles({settings:{aggregator:'consolidator'}}),defaultPercentiles);
  assert.deepEqual([0,0.00001,37.51,100].map(percentileKey),['0.0','1e-05','37.51','100.0']);
  for (const value of [[101],[-1],['95'],null]) assert.throws(()=>consolidatorPercentiles({settings:{aggregator:'consolidator'},modules:{consolidator:{percentiles:value}}}),/percentiles/);
});
test('native reports use cumulative mass and low equivalent, while inspection preserves the saved high equivalent',()=>{
  const a=new ResultAggregator();
  for (const elapsedMs of [0,1,2048,2050,4096,8192,60000,60030]) a.add({timestampMs:1000,executor:'jmeter',scenarioId:'s',label:'s',sampleKind:'transaction',outcome:'passed',elapsedMs});
  const data=a.snapshot(),levels=[0,37.5,37.51,99.9,100];
  assert.equal(data.p99Ms,60031);
  assert.deepEqual(histogramPercentiles(data.rtHist,levels),{0:0,37.5:2.048,37.51:2.05,99.9:60,100:60});
  assert.equal(histogramPercentiles({'2049':2},[100],false)[100],2.049);
  for (const [criterion,failed] of [['p37.5>2048ms',false],['p37.51>2048ms',true],['p99.9>60s',false],['p95=0ms',false]])
    assert.equal(new CriteriaEvaluator([criterion],levels).finish(a).failed,failed);
  assert.deepEqual(histogramPercentiles(null,[95]),{95:null});
});

test('normal replay publishes configured percentile columns, XML, effective config, and a matching criterion',async t=>{
  const {mkdtemp,readFile,rm,writeFile}=await import('node:fs/promises');
  const {tmpdir}=await import('node:os');const {join,resolve}=await import('node:path');
  const {spawnSync}=await import('node:child_process');
  const work=await mkdtemp(join(tmpdir(),'percentile-report-'));t.after(()=>rm(work,{recursive:true,force:true}));
  await writeFile(join(work,'samples.csv'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1000,2048,one,200,OK,true\n1000,4097,one,200,OK,true\n');
  await writeFile(join(work,'plan.json'),JSON.stringify({settings:{'artifacts-dir':'out','check-updates':false},
    modules:{consolidator:{percentiles:[99.95,50,50]}},execution:[{executor:'external-results-loader',scenario:'test','data-file':'samples.csv'}],scenarios:{test:{}},
    reporting:[{module:'final-stats','dump-csv':'stats.csv','dump-xml':'stats.xml'},{module:'passfail',criteria:['p99.95>=4096ms, continue as failed']}]})
  );
  const cli=resolve('dist/cli.js');
  const p=spawnSync(process.execPath,[cli,'plan.json'],{cwd:work,env:{HOME:work,PATH:process.env.PATH},encoding:'utf8'});
  assert.equal(p.status,3,p.stdout+p.stderr);
  assert.match(p.stdout+p.stderr,/Percentile 99\.95%: 4\.096s/);
  const csv=await readFile(join(work,'stats.csv'),'utf8');
  assert.match(csv,/perc_50\.0,perc_99\.95/);
  assert.doesNotMatch(csv,/perc_95\.0/);
  assert.match(await readFile(join(work,'stats.xml'),'utf8'),/param="99\.95"/);
  assert.deepEqual(JSON.parse(await readFile(join(work,'out/effective.json'))).modules.consolidator.percentiles,[50,99.95]);
  const inspected=spawnSync(process.execPath,[cli,'inspect','out'],{cwd:work,encoding:'utf8'});
  assert.equal(inspected.status,0); assert.equal(JSON.parse(inspected.stdout).summary.p99Ms,4099);
});
