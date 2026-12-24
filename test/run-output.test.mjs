// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { stringify } from 'yaml';
import { summarizeKpiRows } from '../dist/kpi-rows.js';
const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('CLI replays measured transactions, preserves failed verdict and exports both percentile populations', async t => {
  const dir = await mkdtemp(join(tmpdir(),'miniperf-output-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await mkdir(join(dir,'home'));
  const epoch=1700000000000;
  const lines=['timeStamp,elapsed,label,responseCode,responseMessage,success,failureMessage'];
  for(let i=0;i<20;i++) lines.push([epoch+i, i===19?1000:10,'Checkout',i===19?503:200,i===19?'Unavailable':'OK',i!==19,i===19?'Checkout assertion failed':''].join(','));
  await writeFile(join(dir,'samples.jtl'),lines.join('\n')+'\n');
  const config={settings:{'artifacts-dir':join(dir,'results'),captureErrorBodies:false},
    execution:[{executor:'external-results-loader','data-file':'samples.jtl','scenario-id':'cart',scenario:{}}],
    reporting:[{module:'passfail',criteria:['fail>0']} ]};
  await writeFile(join(dir,'run.yml'),stringify(config));
  let code=0;
  try {await execute(process.execPath,[cli,'-n','run.yml'],{cwd:dir,env:{...process.env,HOME:join(dir,'home')}});}
  catch(err) {code=err.code;assert.equal(code,3,err.stdout+'\n'+err.stderr);}
  assert.equal(code,3);
  const files=await readdir(join(dir,'results'));
  const kpi=files.find(v=>v.startsWith('maxoperf-kpis.'));
  assert.ok(kpi);
  const rows=(await readFile(join(dir,'results',kpi),'utf8')).trim().split('\n').map(JSON.parse);
  const all=summarizeKpiRows(rows,{scenarioId:'cart',outcome:'all'});
  const passed=summarizeKpiRows(rows,{scenarioId:'cart',outcome:'passed'});
  assert.equal(all.count,20);assert.equal(passed.count,19);
  assert.equal(all.p95Ms,10);assert.equal(all.p99Ms,1000);assert.equal(passed.p99Ms,10);
});

test('scenario manifest binds distinct managed IDs even when execution labels match', async t=>{
  const {bindScenarioManifest}=await import('../dist/scenario-manifest.js');
  const {compilePlan}=await import('../dist/plan.js');
  const dir=await mkdtemp(join(tmpdir(),'miniperf-identity-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const path=join(dir,'manifest.json');
  const plan=compilePlan({execution:[{executor:'k6',scenario:{}},{executor:'k6',scenario:{}}]});
  const entries=['cart','auth'].map((scenarioRef,executionIndex)=>({executionIndex,scenarioRef,scenarioId:'test-'+scenarioRef,executor:'k6',artifactStem:scenarioRef}));
  await writeFile(path,JSON.stringify({version:1,scenarios:entries}));
  const bound=await bindScenarioManifest(plan,path);
  assert.deepEqual(bound.executions.map(x=>x.settings['scenario-ref']),['cart','auth']);
  assert.ok(!('scenario-id' in plan.executions[0].settings));
  await writeFile(path,JSON.stringify({version:1,scenarios:[entries[0],entries[0]]}));
  await assert.rejects(bindScenarioManifest(plan,path),/ambiguous/);
});

test('a historical failure without an assertion message is an error in the verdict and histogram', async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-legacy-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'old.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success\n1700000000000,7,cart,503,Unavailable,false\n');
  await writeFile(join(dir,'replay.yml'),stringify({settings:{'artifacts-dir':'results'},execution:[{executor:'external-results-loader','data-file':'old.jtl',scenario:{}}],reporting:[{module:'passfail',criteria:['fail>0']}]}));
  await assert.rejects(execute(process.execPath,[cli,'-n','replay.yml'],{cwd:dir}),e=>e.code===3);
  const files=await readdir(join(dir,'results'));
  const kpis=(await readFile(join(dir,'results',files.find(s=>s.startsWith('maxoperf-kpis.'))),'utf8')).trim().split('\n').map(JSON.parse);
  const cart=kpis.filter(x=>x.label==='cart');
  assert.deepEqual(cart.map(x=>[x.outcome,x.count,x.rt_hist]),[['all',1,{'7':1}],['failed_error_code',1,{'7':1}]]);
  assert.equal(cart[0].fail,1);
});

test('fresh sample labels and error details redact credentials across measured populations', async t => {
  const {createRunOutput} = await import('../dist/run-output.js');
  const dir = await mkdtemp(join(tmpdir(),'miniperf-sample-label-'));
  t.after(() => rm(dir,{recursive:true,force:true}));
  const output = await createRunOutput(dir,{},undefined,'local',true);
  await output.accept({
    kind:'observation', timestamp:1700000000100, timestampMs:1700000000100,
    scenarioId:'checkout', executor:'fixture', sampleKind:'transaction',outcome:'failed_error_code',
    elapsedMs:50, label:'https://example.org/cart?token=secret-in-label',
    error:{code:'503',message:'Bearer secret-in-message'},
  });
  await output.finish();
  const metrics = await readFile(output.writer.kpiPath,'utf8');
  const errors = await readFile(output.writer.errorPath,'utf8');
  assert.match(metrics,/example.org\/cart/);
  assert.doesNotMatch(metrics + errors,/secret-in-/);
  assert.doesNotMatch(JSON.stringify(output.aggregate.buckets()),/secret-in-/);
  assert.equal(output.aggregate.snapshot().knownFailures,1);
});

test('invalid capture settings stop the CLI before any native work or evidence file',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'miniperf-capture-config-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  // A quoted false and a misspelled value both previously fell through to capture-on.
  for (const [index,value] of ['false','disabled',null].entries()) {
    const artifacts='artifacts-'+index;
    await writeFile(join(dir,'run.json'),JSON.stringify({
      settings:{'artifacts-dir':artifacts,captureErrorBodies:value},
      execution:{executor:'external-results-loader','data-file':'missing.jtl',scenario:{}},
    }));
    await assert.rejects(execute(process.execPath,[cli,'-n','run.json'],{cwd:dir}),
      error=>error.code===1 && error.stdout.includes('captureErrorBodies must be a YAML boolean'));
    const files=await readdir(join(dir,artifacts));
    assert.ok(files.every(name=>!/^maxoperf-(error-bodies|kpis|errors)/.test(name)),JSON.stringify(files));
  }
});
