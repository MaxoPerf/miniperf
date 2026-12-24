// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createServer} from 'node:http';
import {ResultAggregator} from '../dist/results.js';

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const run=promisify(execFile);
const record=(label,runner_id,count,ms,changes={})=>({schema_version:1,source_kind:'kpi',scenario_id:'cart',
  scenario_ref:'cart',executor:'external-results-loader',timestamp:1,label,runner_id,sample_kind:'transaction',
  step_label:'',outcome:'all',count,succ:count,fail:0,sum_rt_ms:count*ms,sumsq_rt_ms:count*ms*ms,
  min_rt_ms:ms,max_rt_ms:ms,rt_hist:{[ms]:count},...changes});
const native=(label,ms,changes={})=>({timestampMs:1000,scenarioId:'cart',scenarioRef:'cart',executor:'external-results-loader',
  label,sampleKind:'transaction',outcome:'passed',elapsedMs:ms,...changes});

test('public CLI reports the same independent mixed samples to saved inspection, CSV and Influx',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mixed-bucket-export-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  let payload='';
  const server=createServer(async(req,res)=>{for await(const data of req)payload+=data;res.writeHead(204);res.end();});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>new Promise(resolve=>server.close(resolve)));
  const rows=[record('pay','one',3,20),record('COMBINED','one',3,20),record('COMBINED','two',2,80)];
  await writeFile(join(dir,'prior.ldjson'),rows.map(JSON.stringify).join('\n')+'\n');
  await writeFile(join(dir,'live.jtl'),'timeStamp,elapsed,label,responseCode,success\n1000,10,pay,200,true\n');
  const out=join(dir,'out'), csv=join(dir,'summary.csv');
  await writeFile(join(dir,'run.json'),JSON.stringify({
    settings:{'artifacts-dir':out},scenarios:{cart:{}},execution:['live.jtl','prior.ldjson'].map(path=>({executor:'external-results-loader',scenario:'cart','data-file':path})),
    reporting:[{module:'final-stats','dump-csv':csv},{module:'influxdb-reporter'}],
    modules:{'influxdb-reporter':{host:'127.0.0.1',port:server.address().port,database:'results',measurement:'fixture'}}
  }));
  await run(process.execPath,[cli,'-n','run.json'],{cwd:dir,timeout:20000});
  const saved=JSON.parse((await run(process.execPath,[cli,'inspect',out],{cwd:dir,timeout:10000})).stdout);
  const csvRows=(await readFile(csv,'utf8')).trim().split('\n').slice(1).map(s=>s.split(',').slice(0,2));
  assert.deepEqual(csvRows,[['','6'],['pay','4']]);
  assert.deepEqual(saved.summary.rtHist,{'10':1,'20':3,'80':2});
  const points=payload.trim().split('\n').filter(line=>line.includes('status=all '));
  assert.equal(points.length,2,JSON.stringify(points));
  assert.match(points.find(line=>line.includes('transaction=pay,')),/ count=4,avg=0\.0175,.*pct95\.0=0\.02,/);
  assert.match(points.find(line=>line.includes('transaction=COMBINED,')),/ count=2,avg=0\.08,/);
});

test('Influx checks wait for offline replay reconciliation but keep streaming a live tail',async t=>{
  const {createRunOutput}=await import('../dist/run-output.js');
  const {createInfluxReporter}=await import('../dist/services/influx.js');
  for(const policy of ['reader','unrestricted']) {
    const dir=await mkdtemp(join(tmpdir(),'mixed-replay-check-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const sources=[{executor:'external-results-loader',scenarioId:'cart',policy}];
    const out=await createRunOutput(dir,{},undefined,'local',true,false,sources);
    t.after(()=>out.finish());
    const requests=[];
    let now=3000;
    const reporter=createInfluxReporter({},{database:'results',measurement:'fixture'},out.aggregate,async(url,init)=>{
      requests.push(init);return new Response(null,{status:204});
    },[],()=>now);
    await reporter.prepare();
    await out.accept({...native('pay',10),kind:'observation',timestamp:1000});
    await reporter.check();
    if(policy==='reader'){
      assert.match(requests[1].body,/transaction=pay,status=all count=1,/);
    }else{
      // A check can land before the second reader starts, or after it stages a row.
      assert.deepEqual(requests.map(r=>r.method),['GET']);
      await out.accept({kind:'replay-aggregate',timestamp:1000,row:record('pay','one',3,20)});
      now+=30000;
      await reporter.check();
      assert.deepEqual(requests.map(r=>r.method),['GET']);
    }
    await out.finish();
    await reporter.flush();
    assert.deepEqual(requests.map(r=>r.method),['GET','POST']);
    if(policy==='unrestricted')assert.match(requests[1].body,/transaction=pay,status=all count=4,avg=0\.0175 /);
  }
});

test('buckets match exact scope across mixed tiers, labels, runners and independent historical outcomes',()=>{
  const results=new ResultAggregator();
  results.add(native('pay',10));results.add(native('COMBINED',7,{timestampMs:2000}));
  results.addHistoricalRows([record('pay','one',3,20),record('COMBINED','one',3,20),record('COMBINED','two',2,80),
    record('pay','one',1,30,{sample_kind:'step',step_label:'pay step'}),record('pay','one',1,40,{sample_kind:'request'}),
    record('COMBINED','three',1,9,{timestamp:2})]);
  for(const rows of [results.buckets(),results.buckets({outcome:'all'})]) {
    const tx=rows.filter(r=>r.sampleKind==='transaction');
    assert.equal(tx.reduce((n,r)=>n+r.count,0),results.snapshot().count);
    assert.deepEqual(tx.find(r=>r.timestampMs===1000 && r.label==='pay').rtHist,{'10':1,'20':3});
    assert.deepEqual(tx.find(r=>r.timestampMs===1000 && r.label==='COMBINED').rtHist,{'80':2});
    assert.deepEqual(tx.find(r=>r.timestampMs===2000).rtHist,{'7':1,'9':1});
    assert.deepEqual(rows.find(r=>r.sampleKind==='step').rtHist,{'30':1});
    assert.deepEqual(rows.find(r=>r.sampleKind==='request').rtHist,{'40':1});
  }
});

test('report intervals combine equal wire keys across scenarios and keep recorded errors and native gauges',()=>{
  const results=new ResultAggregator();
  results.add(native('pay',9,{bytes:2,latencyMs:1,responseCode:'200',concurrency:1,partitionId:'worker-a'}));
  results.add(native('pay',19,{scenarioId:'other',scenarioRef:'other',bytes:3,latencyMs:4,responseCode:'200',concurrency:2,partitionId:'worker-b'}));
  results.add(native('COMBINED',29,{scenarioId:'third',scenarioRef:'third',bytes:1,latencyMs:1,responseCode:'200',concurrency:3,partitionId:'worker-c'}));
  const named=results.reportingIntervals().find(row=>row.label==='pay');
  assert.equal(named.count,2);assert.equal(named.concurrency,3);assert.equal(named.bytes,5);
  assert.deepEqual(named.rtHist,{'9':1,'19':1});
  assert.equal(results.reportingIntervals(true)[0].count,3);
  assert.equal(results.reportingIntervals(true)[0].concurrency,6);
  assert.equal(results.buckets({outcome:'all'}).length,3);

  results.addHistoricalRows([record('pay','one',1,27,{succ:0,fail:1})],[
    {timestamp:1,scenario_id:'cart',scenario_ref:'cart',executor:'external-results-loader',runner_id:'one',
      label:'pay',responseCode:'503',responseMessage:'fixture',errorType:'unknown',sample_count:1}]);
  const mixed=results.reportingIntervals().find(row=>row.label==='pay');
  assert.equal(mixed.count,3);assert.equal(mixed.bytes,null);assert.equal(mixed.concurrency,null);
  assert.deepEqual(mixed.errors,[{code:'503',message:'fixture',count:1}]);
  assert.equal(results.snapshot({sampleKind:'request'}).errors.length,0);
});

test('saved writer separates unpartitioned input from the actual local runner and managed output merges the measured bins',async t=>{
  const {createRunOutput}=await import('../dist/run-output.js');
  const {loadInspection}=await import('../dist/inspect.js');
  async function create(managed) {
    const dir=await mkdtemp(join(tmpdir(),'mixed-writer-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    return [dir,await createRunOutput(dir,{},undefined,'runner-0000000001',true,managed)];
  }
  for(const managed of [false,true]) {
    const [dir,out]=await create(managed);
    await out.accept({...native('pay',9),kind:'observation',timestamp:1000});
    await out.accept({...native('pay',31),kind:'replay-unclassified',failureObserved:true,timestamp:1000});
    await out.accept({kind:'replay-aggregate',timestamp:1000,row:record('pay',undefined,2,20)});
    await out.finish();
    const wire=(await readFile(out.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
    const saved=(await loadInspection(dir)).aggregate;
    assert.deepEqual(saved.snapshot().rtHist,{'9':1,'20':2,'31':1});
    assert.deepEqual(saved.snapshot({label:'COMBINED'}).rtHist,{'9':1,'20':2,'31':1});
    assert.deepEqual(saved.snapshot({outcome:'passed'}).rtHist,{'9':1,'20':2});
    assert.equal(saved.snapshot({outcome:'failed_assertion'}).selectionUnavailable,true);
    if (managed) {
      for (const label of ['pay','COMBINED']) {
        const rows=wire.filter(row=>row.label===label);
        assert.deepEqual(rows.map(row=>[row.outcome,row.count]),[['all',4],['passed',3]]);
        assert.equal(rows[0].succ,3);assert.equal(rows[0].fail,1);assert.equal(rows[0].sum_rt_ms,80);
        assert.deepEqual(rows[1].rt_hist,{'9':1,'20':2});
      }
    } else assert.deepEqual(new Set(wire.filter(row=>row.label==='pay').map(row=>row.runner_id)),new Set([undefined,'runner-0000000001']));
  }

  for (const [managed,elapsedMs,row,message] of [
    [false,10,record('pay','runner-0000000001',1,20),/same runner/],
    [false,null,record('pay',undefined,1,20),/timing-unavailable/],
    [true,10,record('pay',undefined,1,20,{custom_gauge:123}),/unknown aggregation/],
    [true,10,record('COMBINED','two',1,20),/combined-only/],
  ]) {
    const [,out]=await create(managed);
    await out.accept({...native('pay',elapsedMs),kind:'observation',timestamp:1000});
    await out.accept({kind:'replay-aggregate',timestamp:1000,row});
    await assert.rejects(out.finish(),message);
    assert.deepEqual(out.aggregate.reportingIntervals(),[], 'failed reconciliation must not publish partial points');
    assert.equal(await readFile(out.writer.kpiPath,'utf8'),'');
  }
});

test('a held replay scope permits independent publication while criteria wait for the full second',async t=>{
  const {LdjsonWriter}=await import('../dist/ldjson.js');
  const spec={scenarioId:'cart',executor:'external-results-loader'};
  const older=record('pay',undefined,2,20);
  for (const flushFirst of [true,false]) {
    const dir=await mkdtemp(join(tmpdir(),'mixed-scope-release-'));t.after(()=>rm(dir,{recursive:true,force:true}));
    const closed=[];
    const writer=await LdjsonWriter.create({directory:dir,runnerId:'this-runner',flushIntervalMs:0,onClosedSecond:ts=>closed.push(ts)});
    writer.holdReplaySecond(1,spec.executor,spec.scenarioId);
    await writer.add(native('pay',9));
    await writer.add(native('B',12,{scenarioId:'other'}));
    await writer.add(native('C',17,{executor:'other'}));
    const read=async()=> (await readFile(writer.kpiPath,'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
    if(flushFirst){
      await writer.flushBefore(2000);
      assert.deepEqual(new Set((await read()).map(row=>row.label)),new Set(['B','C','COMBINED']));
      assert.deepEqual(closed,[]);
      writer.holdReplaySecond(1,spec.executor,spec.scenarioId);
      await writer.add(native('pay',11));
    }
    await writer.addReplayRows([older],[]);
    if(!flushFirst) assert.deepEqual(new Set((await read()).map(row=>row.label)),new Set(['pay','COMBINED']));
    assert.deepEqual(closed,[]);
    await writer.finalize();
    const {loadInspection}=await import('../dist/inspect.js');
    assert.equal((await loadInspection(dir)).aggregate.snapshot().count,flushFirst?6:5);
    assert.deepEqual(closed,[1000]);
  }
});

test('a replay-only earlier second holds later criterion verdicts without holding later publication',async t=>{
  const {LdjsonWriter}=await import('../dist/ldjson.js');
  const dir=await mkdtemp(join(tmpdir(),'replay-criterion-order-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const closed=[];
  const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0,onClosedSecond:ts=>closed.push(ts)});
  writer.holdReplaySecond(1,'external-results-loader','cart');
  await writer.add(native('B',12,{scenarioId:'other',timestampMs:2000}));
  await writer.flushBefore(3000);
  assert.match(await readFile(writer.kpiPath,'utf8'),/"label":"B"/);
  assert.deepEqual(closed,[]);
  await writer.addReplayRows([record('pay','one',1,20)],[]);
  await writer.finalize();
  assert.deepEqual(closed,[1000,2000]);
});

test('fresh errors gain the local runner identity only where retained KPIs split that population',async()=>{
  const {combineOutput}=await import('../dist/mixed-output.js');
  const secondScenario={scenario_id:'second',scenario_ref:'second'};
  const freshKpis=[record('pay',undefined,1,10),record('pay',undefined,1,12,secondScenario)];
  const recordedKpi=record('pay','archived-runner',1,20);
  const error={schema_version:1,source_kind:'error',timestamp:1,scenario_id:'cart',scenario_ref:'cart',
    executor:'external-results-loader',label:'pay',responseCode:'200',responseMessage:'body assertion',
    errorType:'assertion',sample_count:1};
  const companion={...error,...secondScenario,responseMessage:'companion error',responseCode:'503',errorType:'error'};
  const fresh={kpis:freshKpis,errors:[error,{...error,...secondScenario}],untimed:[]};
  const replay={kpis:[recordedKpi],errors:[companion],untimed:[]};
  const combined=combineOutput(fresh,replay,'current-runner',false);
  assert.deepEqual(combined.errors.filter(row=>row.scenario_id==='cart').map(row=>row.runner_id),['current-runner']);
  assert.deepEqual(combined.errors.filter(row=>row.scenario_id==='second'),[{...error,...secondScenario},companion]);
  const sidecarOnly=combineOutput(fresh,{...replay,kpis:[]},'different-runner',false);
  assert.deepEqual(sidecarOnly.errors,[...fresh.errors,companion]);
});
