// tier: e2e
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,readdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LdjsonWriter} from '../dist/ldjson.js';
import {createRunOutput} from '../dist/run-output.js';
import {parseFunctionalReport} from '../dist/executors/functional/readers.js';
import {loadInspection} from '../dist/inspect.js';

const sample={timestampMs:1000,scenarioId:'s',scenarioRef:'ref',executor:'fixture',label:'checkout',sampleKind:'transaction'};
test('measured zero and absent failure timing retain outcomes through sidecar round trip',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'untimed-'));t.after(()=>rm(dir,{recursive:true,force:true}));
 const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
 await writer.add({...sample,outcome:'passed',elapsedMs:0});await writer.add({...sample,outcome:'failed_assertion',elapsedMs:null,error:{code:'assert',message:'failed'}});await writer.finalize();
 const files=await readdir(dir);const side=files.find(name=>name.startsWith('miniperf-untimed.')&&name.endsWith('.ldjson'));assert.ok(side);const rows=(await readFile(join(dir,side),'utf8')).trim().split('\n').map(JSON.parse);
 const passed=rows.find(row=>row.label==='checkout'&&row.outcome==='passed'),failed=rows.find(row=>row.label==='checkout'&&row.outcome==='failed_assertion');
 assert.equal(passed.timed_count,1);assert.deepEqual(passed.timed_rt_hist,{'0':1});assert.equal(failed.count,1);assert.equal(failed.timed_count,0);assert.equal('timed_rt_hist' in failed,false);
 const kpis=(await readFile(writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse);const counts=kpis.find(row=>row.label==='checkout');assert.equal(counts.throughput,2);assert.equal(counts.fail,1);assert.equal(counts.timing_unavailable,true);assert.equal('count' in counts,false);assert.equal('avg_rt' in counts,false);const {validate}=await import('../dist/schemas/index.js');assert.deepEqual(validate('scenario-kpi','1.0.0',counts),[]);
 const saved=await loadInspection(dir);const all=saved.aggregate.snapshot();assert.equal(all.count,2);assert.equal(all.knownFailures,1);assert.equal(all.p95Ms,null);assert.equal(saved.aggregate.snapshot({outcome:'passed'}).p95Ms,0);assert.equal(saved.aggregate.snapshot({outcome:'failed_assertion'}).timingAvailable,false);const {CriteriaEvaluator}=await import('../dist/criteria.js');assert.equal(new CriteriaEvaluator(['fail>40%']).finish(saved.aggregate).failed,true);
});
test('managed v1 mode fails before accepting missing timing and never writes an invalid KPI row',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'untimed-managed-'));t.after(()=>rm(dir,{recursive:true,force:true}));const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0,allowUntimed:false});
 await assert.rejects(writer.add({...sample,outcome:'failed_assertion',elapsedMs:null}),/managed|untimed/i);await assert.rejects(writer.finalize());assert.equal((await readFile(writer.kpiPath,'utf8')).trim(),'');
});

test('partial timing within one outcome keeps measured-zero evidence without advertising a percentile',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'untimed-partial-'));t.after(()=>rm(dir,{recursive:true,force:true}));const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
 await writer.add({...sample,outcome:'passed',elapsedMs:0});await writer.add({...sample,outcome:'passed',elapsedMs:null});await writer.finalize();
 const side=(await readdir(dir)).find(name=>name.startsWith('miniperf-untimed.'));const rows=(await readFile(join(dir,side),'utf8')).trim().split('\n').map(JSON.parse);const row=rows.find(x=>x.label==='checkout');assert.equal(row.count,2);assert.equal(row.timed_count,1);assert.deepEqual(row.timed_rt_hist,{'0':1});
 const loaded=await loadInspection(dir);assert.equal(loaded.aggregate.snapshot({outcome:'passed'}).count,2);assert.equal(loaded.aggregate.snapshot({outcome:'passed'}).p95Ms,null);
 await rm(join(dir,side));await assert.rejects(loadInspection(dir),/sidecar required/i);
});

test('CLI replays an untimed functional result, enforces failure criteria and preserves measured zero',async t=>{
 const {spawnSync}=await import('node:child_process');
 const {mkdir,writeFile}=await import('node:fs/promises');
 const {fileURLToPath}=await import('node:url');
 const root=await mkdtemp(join(tmpdir(),'untimed-cli-'));t.after(()=>rm(root,{recursive:true,force:true}));
 const input=join(root,'input'),output=join(root,'output');
 await mkdir(input);
 const native = await createRunOutput(input,{},undefined,'runner',true);
 const report = '<testsuite timestamp="2025-01-01T00:00:00Z"><testcase name="checkout" time="0"/><testcase name="checkout"><failure type="AssertionError" message="failed"/></testcase><testcase name="health" time="0.025"/></testsuite>';
 for (const event of parseFunctionalReport('junit-xml',report,{scenarioId:'s',scenarioRef:'ref',executor:'junit'})) await native.accept(event);
 await native.finish();
 await writeFile(join(root,'run.json'),JSON.stringify({
  settings:{'artifacts-dir':output},execution:[{executor:'external-results-loader','data-file':native.writer.kpiPath,scenario:{}}],
  reporting:[{module:'passfail',criteria:['fail>30%']}]
 }));
 const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
 const result=spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:root,encoding:'utf8',timeout:15000});
 assert.equal(result.status,3,result.stdout+result.stderr);
 const {aggregate}=await loadInspection(output);
 assert.equal(aggregate.snapshot().count,3);
 assert.equal(aggregate.snapshot().p95Ms,null);
 assert.equal(aggregate.snapshot({label:'COMBINED'}).count,3);
 assert.equal(aggregate.snapshot({label:'checkout',outcome:'passed'}).p95Ms,0);
 assert.equal(aggregate.snapshot({label:'health'}).p95Ms,25);
 assert.equal(aggregate.snapshot({outcome:'failed_assertion'}).knownFailures,1);
 assert.equal(aggregate.buckets({outcome:'all'}).reduce((n,row)=>n+row.count,0),3);
 const {AssistantService}=await import('../dist/assistant/service.js');
 const assistant=await AssistantService.create(root);
 const resultPath=join('output','maxoperf-kpis.ldjson');
 const inspected=await assistant.results(resultPath,{label:'checkout',outcome:'passed'});
 assert.equal(inspected.summary.count,1);
 assert.equal(inspected.summary.p95Ms,0);
 const managed=spawnSync(process.execPath,[cli,'-n','run.json'],{cwd:root,env:{...process.env,MAXOPERF_RUN_ID:'managed'},encoding:'utf8',timeout:15000});
 assert.equal(managed.status,1);
 assert.match(managed.stdout+managed.stderr,/Managed v1 output does not support untimed/);
 assert.equal(await readFile(join(output,'maxoperf-kpis.1.ldjson'),'utf8'),'');
});
