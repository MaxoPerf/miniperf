import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));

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
  assert.match(run.stdout,/miniperf failed\. all transactions 2, known failures 1, p95 800 ms/);
  assert.doesNotMatch(run.stdout,/\x1b/);
  const filtered=spawnSync(process.execPath,[cli,'-n','run.json','--exclude-failed-transactions','-o','settings.artifacts-dir=filtered'],{cwd:dir,encoding:'utf8'});
  assert.equal(filtered.status,3,filtered.stderr);
  assert.match(filtered.stdout,/miniperf failed\. passed transactions 1, known failures 0, p95 10 ms/);
  const retained=execFileSync(process.execPath,[cli,'inspect',join(dir,'filtered'),'--plain'],{encoding:'utf8'});
  assert.match(retained,/all transactions 2, known failures 1, p95 800 ms/);
  const invalid=spawnSync(process.execPath,[cli,'-n','run.json','-o','modules.console.filter=successes','-o','settings.artifacts-dir=invalid'],{cwd:dir,encoding:'utf8'});
  assert.equal(invalid.status,1);
  assert.match(invalid.stdout,/modules\.console\.filter/);
  const saved=execFileSync(process.execPath,[cli,'inspect',join(dir,'results'),'--plain','--exclude-failed-transactions'],{encoding:'utf8'});
  assert.match(saved,/passed transactions 1, known failures 0, p95 10 ms/);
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
  const screen=renderTerminal({status:'saved',tier:'transaction',filter:'all',window:'all',selectedId:'cart',aggregator:aggregate},160,48);
  assert.match(screen,/Multiple/);
  assert.match(screen,/p95 10 ms.*p99 800 ms/);
  assert.deepEqual(plainScenarios(aggregate,'all'),['cart (Multiple): 100 transactions, p95 10 ms, p99 800 ms, known failures 2']);
  assert.equal(plainSummary(aggregate,'all'),'all transactions 100, known failures 2, p95 10 ms, p99 800 ms');
});
