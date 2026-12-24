// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

// feature: cliFlags/plain modules/console
test('a normal plain YAML run emits append-only results, its real verdict, and no TUI commands',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-plain-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const header='timeStamp,elapsed,label,responseCode,responseMessage,success,failureMessage';
  await writeFile(join(dir,'input.jtl'),header+'\n100000,10,cart,200,OK,true,\n100001,800,cart,503,Unavailable,false,Response was unavailable\n');
  const project={settings:{'artifacts-dir':join(dir,'results')},modules:{console:{mode:'plain'}},
    execution:[{executor:'external-results-loader','data-file':'input.jtl','scenario-id':'cart',scenario:{}}],
    reporting:[{module:'passfail',criteria:['fail>0']}]};
  await writeFile(join(dir,'run.json'),JSON.stringify(project));
  const run=spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:dir,encoding:'utf8'});
  assert.equal(run.status,3,run.stderr);
  assert.match(run.stdout,/✗ FAILED  exit code 3/);
  assert.match(run.stdout,/2 transactions in .*1 failed \(50%\)/);
  assert.match(run.stdout,/scenario +count +avg.*\n\S+ +2 +405 .* 800 .* 50%/);
  assert.doesNotMatch(run.stdout,/\x1b/);
  const filtered=spawnSync(process.execPath,[cli,'-n','run.json','--exclude-failed-transactions','-o','settings.artifacts-dir=filtered'],{cwd:dir,encoding:'utf8'});
  assert.equal(filtered.status,3,filtered.stderr);
  assert.match(filtered.stdout,/✗ FAILED  exit code 3/);
  assert.match(filtered.stdout,/1 transaction in .*0 failed \(0%\)/);
  const retained=execFileSync(process.execPath,[cli,'inspect',join(dir,'filtered'),'--plain'],{encoding:'utf8'});
  assert.match(retained,/All-run avg 0\.405 s, 50% failures/);
  assert.match(retained,/all transactions 2, known failures 1, avg 405 ms\n/);
  const invalid=spawnSync(process.execPath,[cli,'-n','run.json','-o','modules.console.filter=successes','-o','settings.artifacts-dir=invalid'],{cwd:dir,encoding:'utf8'});
  assert.equal(invalid.status,1);
  assert.match(invalid.stdout,/modules\.console\.filter/);
  const saved=execFileSync(process.execPath,[cli,'inspect',join(dir,'results'),'--plain','--exclude-failed-transactions'],{encoding:'utf8'});
  assert.match(saved,/passed transactions 1, known failures 0, avg \d+ ms\n/);
  assert.doesNotMatch(saved,/\x1b/);
});

test('plain output identifies combined executors and matches interactive tail latency',async()=>{
  const {ResultAggregator}=await import('../dist/results.js');
  const {plainSummary,plainScenarios}=await import('../dist/terminal/plain.js');
  const {renderTerminal}=await import('../dist/terminal/index.js');
  const aggregate=new ResultAggregator();
  for(const [executor,count,ms,outcome] of [['one',98,10,'passed'],['two',2,800,'failed_error_code']]){
    const row={schema_version:1,source_kind:'kpi',timestamp:100,scenario_id:'cart',executor,label:'pay',
      sample_kind:'transaction',count,sum_rt_ms:count*ms,sumsq_rt_ms:count*ms*ms,min_rt_ms:ms,max_rt_ms:ms,rt_hist:{[ms]:count}};
    aggregate.addHistoricalRows([{...row,outcome:'all'},{...row,outcome}]);
  }
  const screen=renderTerminal({status:'saved',tier:'transaction',filter:'all',window:'all',selectedId:'cart',aggregator:aggregate,detail:true},160,48);
  assert.match(screen,/Multiple/);
  assert.match(screen,/p95 10 ms.*p99 800 ms/);
  assert.deepEqual(plainScenarios(aggregate,'all'),['cart (Multiple): 100 transactions, p95 10 ms, p99 800 ms, known failures 2']);
  assert.equal(plainSummary(aggregate,'all'),'all transactions 100, known failures 2, p95 10 ms, p99 800 ms');
});

test('compact, wide and plain activity distinguish rare outcomes from zero and total failure',async()=>{
  const {ResultAggregator}=await import('../dist/results.js');
  const {plainActivity,plainSummary}=await import('../dist/terminal/plain.js');
  const {renderTerminal}=await import('../dist/terminal/index.js');
  for(const [passed,failed,rate] of [
    [100,1,'0.99'],[1,2,'66.67'],[9999,1,'0.01'],[1,9999,'99.99'],
    [10000,1,'<0.01'],[1,10000,'>99.99'],[100000,1,'<0.01'],[1,100000,'>99.99'],
  ]) {
    const aggregator=new ResultAggregator();
    for(const [count,outcome,timestamp] of [[failed,'failed_assertion',1],[passed,'passed',2]]) {
      const row={schema_version:1,source_kind:'kpi',timestamp,scenario_id:'cart',executor:'fixture',label:'pay',
        sample_kind:'transaction',count,sum_rt_ms:count*40,sumsq_rt_ms:count*1600,min_rt_ms:40,max_rt_ms:40,rt_hist:{40:count}};
      aggregator.addHistoricalRows([{...row,outcome:'all'},{...row,outcome}]);
    }
    const expected=rate+'% failures';
    assert.ok(plainSummary(aggregator,'all').startsWith('all transactions '+(passed+failed)+', known failures '+failed+(passed+failed<20?'':', p95')));
    const plain=plainActivity(aggregator,'all');
    assert.ok(plain.includes(expected),plain);
    assert.ok(plain.includes(passed+' passed, 0 failed'),plain);
    for(const [width,height] of [[80,24],[160,48]]) {
      const frame=renderTerminal({status:'saved',filter:'all',aggregator},width,height);
      assert.ok(frame.includes(' '+rate+'%'),frame);
      assert.ok(frame.includes((passed+failed)+' samples'),frame);
    }
  }
});

// integration feature: modules/console
test('live, final and saved console summaries keep every observer independent of registration order',async t=>{
  const {ResultAggregator}=await import('../dist/results.js');
  const {attachPlainTerminal,plainActivity}=await import('../dist/terminal/plain.js');
  const {renderTerminal}=await import('../dist/terminal/index.js');
  const {createRunOutput}=await import('../dist/run-output.js');
  const dir=await mkdtemp(join(tmpdir(),'mini-blended-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const output=await createRunOutput(dir,{},undefined,'west',true);
  for(const [outcome,elapsedMs] of [['passed',100],['failed_error_code',200]]){
    await output.accept({kind:'observation',timestampMs:1000,timestamp:1000,scenarioId:'cart',executor:'fixture',label:'cart',
      sampleKind:'transaction',outcome,elapsedMs,concurrency:2,partitionId:'runner'});
  }
  await output.finish();
  const retained=(await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);
  assert.deepEqual(new Set(retained.map(row=>row.outcome)),new Set(['all','passed','failed_error_code']));
  const cases={};
  for(const name of ['ordinary','blended','failure','empty','split']){
    for(const consoleFirst of [true,false]){
      const aggregate=new ResultAggregator();
      const add=(outcome,elapsedMs)=>aggregate.add({timestampMs:1000,scenarioId:'cart',executor:'fixture',label:'cart',
        sampleKind:'transaction',outcome,elapsedMs,concurrency:2,partitionId:'runner'});
      if(name==='blended')aggregate.addHistoricalRows(retained);
      else if(name!=='empty'){
        if(name!=='failure')add('passed',100);
        add('failed_error_code',200);
      }
      const filter=name==='split'?'passed':'all';
      const observe=()=>['all','passed','failed_error_code','failed_assertion'].map(outcome=>aggregate.snapshot({outcome}));
      const before=observe();
      const lines=[];
      const terminal=attachPlainTerminal(aggregate,{write:line=>lines.push(line),columns:120},filter);
      let observed;
      for(const listener of (consoleFirst?[()=>terminal.refresh(),()=>{observed=observe();}]:[()=>{observed=observe();},()=>terminal.refresh()]))listener();
      terminal.finish('completed');
      const saved=plainActivity(aggregate,filter);
      const screen=renderTerminal({aggregator:aggregate,status:'saved',filter},180,30);
      assert.deepEqual(observed,before);
      assert.deepEqual(observe(),before);
      // The streamed summary reports the same all-run failure share as the saved line.
      if(name==='empty')assert.match(lines.join(''),/No transactions were measured/);
      else assert.ok(lines.join('').includes('('+saved.match(/([<>]?[\d.]+%) failures$/)[1]+')'),lines.join(''));
      // The dashboard shows the same all-run failure share, and nothing at all before the first sample.
      if(name==='empty')assert.match(screen,/Waiting for samples/);
      else assert.ok(screen.includes(' '+saved.match(/([<>]?[\d.]+%) failures$/)[1]),screen);
      if(cases[name])assert.equal(cases[name],saved);
      cases[name]=saved;
    }
  }
  assert.equal(cases.blended,'Latest second 2 VUs, 1 passed, 1 failed, avg 0.150 s | All-run avg 0.150 s, 50% failures');
  assert.equal(cases.ordinary,cases.blended);
  assert.match(cases.failure,/0 passed, 1 failed, avg 0.200 s .*100% failures/);
  assert.match(cases.split,/1 passed, 0 failed, avg 0.100 s .*0% failures/);
  assert.match(cases.empty,/0 passed, 0 failed, avg unavailable .*0% failures/);
  if(process.env.MINIPERF_CONSOLE_RECEIPT)await writeFile(process.env.MINIPERF_CONSOLE_RECEIPT,JSON.stringify(cases));
});

test('plain activity keeps late seconds, unknowns and missing latency distinct from zero',async()=>{
  const {ResultAggregator}=await import('../dist/results.js');
  const {plainActivity}=await import('../dist/terminal/plain.js');
  const aggregate=new ResultAggregator();
  const common={scenarioId:'cart',executor:'fixture',label:'cart',sampleKind:'transaction'};
  aggregate.add({...common,timestampMs:2000,elapsedMs:300,outcome:'failed_assertion'});
  aggregate.add({...common,timestampMs:1000,elapsedMs:100,outcome:'passed'});
  assert.equal(plainActivity(aggregate,'all'),'Latest second VUs unavailable, 0 passed, 1 failed, avg 0.300 s | All-run avg 0.200 s, 50% failures');
  assert.match(plainActivity(aggregate,'passed'),/0 passed, 0 failed, avg unavailable .*avg 0.100 s, 0% failures/);
  const old=new ResultAggregator();
  old.addHistoricalRows([{schema_version:1,source_kind:'kpi',scenario_id:'cart',executor:'fixture',label:'cart',sample_kind:'transaction',
    timestamp:3,outcome:'all',count:1,sum_rt_ms:200,sumsq_rt_ms:40000,min_rt_ms:200,max_rt_ms:200,rt_hist:{200:1}}]);
  assert.match(plainActivity(old,'all'),/1 unknown.*failure rate unavailable/);
  assert.match(plainActivity(old,'passed'),/Latest second unavailable .*All-run unavailable/);
});

test('real CLI reporter order and managed aggregate declaration leave final CSV and retained outcomes unchanged',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'mini-console-order-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'input.jtl'),[
    'timeStamp,elapsed,label,responseCode,responseMessage,success,allThreads,failureMessage',
    '1700000000000,100,cart,200,OK,true,2,',
    '1700000000010,200,cart,503,Offline,false,2,Expected success',
  ].join('\n')+'\n');
  const results=[];
  for(const [index,order] of [
    ['console','final-stats'],['final-stats','console'],
    ['console','maxoperf_aggregate_ldjson','final-stats'],['final-stats','maxoperf_aggregate_ldjson','console'],
  ].entries()){
    const out='results-'+index;
    const project={settings:{artifactsDir:out},modules:{console:{mode:'plain'}},
      execution:[{executor:'external-results-loader',dataFile:'input.jtl',scenarioId:'cart',scenario:{}}],
      reporting:order.map(module=>module==='final-stats'?{module,'dump-csv':out+'.csv'}:{module})};
    await writeFile(join(dir,'run.json'),JSON.stringify(project));
    const stdout=execFileSync(process.execPath,[cli,'-n','run.json'],{cwd:dir,encoding:'utf8',timeout:15000});
    assert.match(stdout,/2 transactions in .*1 failed \(50%\)/);
    const rows=(await readFile(join(dir,out,'maxoperf-kpis.ldjson'),'utf8')).trim().split('\n').map(JSON.parse);
    assert.deepEqual(new Set(rows.map(row=>row.outcome)),new Set(['all','passed','failed_assertion']));
    results.push({csv:await readFile(join(dir,out+'.csv'),'utf8'),rows:rows.map(({label,outcome,count,succ,fail})=>({label,outcome,count,succ,fail}))});
  }
  for(const result of results.slice(1))assert.deepEqual(result,results[0]);
});

test('under 20 samples the summary has no percentiles or histogram, from 20 it has them',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-few-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  for(const [count,full] of [[1,false],[19,false],[20,true]]){
    await writeFile(join(dir,'input.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n'+
      Array.from({length:count},(_,i)=>(100000+i*500)+','+(10+i)+',cart,200,OK,true').join('\n')+'\n');
    await writeFile(join(dir,'run.json'),JSON.stringify({settings:{'artifacts-dir':'out'+count},modules:{console:{mode:'plain'}},
      execution:[{executor:'external-results-loader','data-file':'input.jtl',scenario:{}}]}));
    const run=spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:dir,encoding:'utf8'});
    assert.equal(run.status,0,run.stderr);
    const result=run.stdout.slice(run.stdout.indexOf('── Result'),run.stdout.indexOf('Results: '));
    const inspected=execFileSync(process.execPath,[cli,'inspect',join(dir,'out'+count),'--plain'],{encoding:'utf8'});
    assert.match(result,/scenario +count +avg/);
    for(const [text,part] of [[result,/p95/],[result,/Latency distribution/],[inspected,/all transactions \d+, known failures 0, p95 \d+ ms/]])
      assert.equal(part.test(text),full,count+' samples: '+part);
  }
});

test('a run that reports requests only is summarized by its requests',async()=>{
  const {ResultAggregator,measuredTier}=await import('../dist/results.js');
  const {runSummary}=await import('../dist/terminal/report.js');
  const {detectLook}=await import('../dist/terminal/chart.js');
  const aggregate=new ResultAggregator();
  const add=(sampleKind,timestampMs)=>aggregate.add({timestampMs,scenarioId:'books',executor:'locust',label:'/record',
    sampleKind,elapsedMs:40,outcome:'passed'});
  for(let second=0;second<4;second++)add('request',1000*second+1000);
  assert.equal(measuredTier(aggregate),'request');
  assert.equal(measuredTier(aggregate,5),'transaction','a live view waits before it leaves the transactions');
  const summary=()=>runSummary(aggregate,{look:detectLook({isTTY:false}),columns:100},{exitCode:0});
  assert.match(summary(),/4 requests in 00:04 · 1 req\/s avg/);
  assert.match(summary(),/── Requests/);
  add('transaction',2000);
  assert.equal(measuredTier(aggregate),'transaction');
  assert.match(summary(),/1 transaction in/);
});
