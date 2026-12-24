// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, cp, mkdir, mkdtemp, readFile, rename, stat, truncate, writeFile, rm, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { loadInspection } from '../dist/inspect.js';
import { validate } from '../dist/schemas/index.js';

const row=(outcome,count,ms)=>({schema_version:1,source_kind:'kpi',timestamp:1000,scenario_id:'cart',scenario_ref:'checkout',executor:'jmeter',label:'checkout',sample_kind:'transaction',step_label:'',outcome,count,sum_rt_ms:count*ms,sumsq_rt_ms:count*ms*ms,min_rt_ms:ms,max_rt_ms:ms,rt_hist:{[ms]:count}});
const fixture=async()=>{const dir=await mkdtemp(join(tmpdir(),'inspect-'));const rows=[row('all',2,10),row('passed',1,10),row('failed_error_code',1,10)];await writeFile(join(dir,'maxoperf-kpis.ldjson'),rows.map(JSON.stringify).join('\n')+'\n');await writeFile(join(dir,'maxoperf-errors.ldjson'),'');return dir;};
test('loads the real canonical populations without double counting and never writes artifacts',async()=>{const dir=await fixture();try{const before=await readdir(dir);const loaded=await loadInspection(dir);assert.equal(loaded.aggregate.snapshot().count,2);assert.equal(loaded.aggregate.snapshot({outcome:'passed'}).count,1);assert.equal(loaded.aggregate.snapshot({outcome:'failed_error_code'}).count,1);assert.deepEqual(await readdir(dir),before);}finally{await rm(dir,{recursive:true,force:true})}});
test('headless CLI outputs versioned filtered JSON and rejects corrupt or ambiguous files',async()=>{const dir=await fixture();try{const run=spawnSync(process.execPath,['dist/cli.js','inspect',dir,'--filter=passed'],{encoding:'utf8'});assert.equal(run.status,0,run.stderr);const output=JSON.parse(run.stdout);assert.equal(output.schema_version,'1.0.0');assert.equal(output.summary.count,1);assert.equal(output.filter,'passed');assert.deepEqual(validate('inspect-summary','1.0.0',output),[]);
 await writeFile(join(dir,'maxoperf-kpis.1.ldjson'),'{}\n');assert.notEqual(spawnSync(process.execPath,['dist/cli.js','inspect',dir],{encoding:'utf8'}).status,0);await rm(join(dir,'maxoperf-kpis.1.ldjson'));await writeFile(join(dir,'maxoperf-kpis.ldjson'),'{bad}\n');assert.notEqual(spawnSync(process.execPath,['dist/cli.js','inspect',dir],{encoding:'utf8'}).status,0);
 }finally{await rm(dir,{recursive:true,force:true})}});

test('inspect legacy blended rows reports unavailable cohort rather than fabricated zero',async()=>{const dir=await fixture();try{await writeFile(join(dir,'maxoperf-kpis.ldjson'),JSON.stringify(row('all',2,10))+'\n');const saved=await loadInspection(dir);assert.equal(saved.aggregate.snapshot({outcome:'passed'}).selectionUnavailable,true);}finally{await rm(dir,{recursive:true,force:true})}});

test('real completed-run PTY filters and exits without modifying artifacts',async()=>{
 const dir=await fixture();const before=await readdir(dir);const runner=`import os,pty,fcntl,termios,struct,select,subprocess,sys,time
master,slave=pty.openpty();fcntl.ioctl(slave,termios.TIOCSWINSZ,struct.pack('HHHH',24,80,0,0));p=subprocess.Popen([sys.argv[1],'dist/cli.js','inspect',sys.argv[2]],stdin=slave,stdout=slave,stderr=slave,close_fds=True);os.close(slave);out=b''
def read(t):
 global out
 end=time.monotonic()+t
 while time.monotonic()<end:
  r,_,_=select.select([master],[],[],0.1)
  if r:
   try:out+=os.read(master,65536)
   except OSError:break
end=time.monotonic()+10
while b'SAVED' not in out and time.monotonic()<end and p.poll() is None: read(0.1)
os.write(master,b'f');read(0.2);os.write(master,b'q');read(0.4)
try:code=p.wait(timeout=4)
except subprocess.TimeoutExpired:p.kill();code=p.wait()
os.close(master);sys.stdout.buffer.write(out);sys.exit(code)`;
 try{const run=spawnSync('python3',['-c',runner,process.execPath,dir],{encoding:'utf8',timeout:16000});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/SAVED/);assert.match(run.stdout,/2 samples/);assert.match(run.stdout,/Passed/);assert.match(run.stdout,/1 sample\b/);assert.match(run.stdout,/\x1b\[\?1049l/);assert.deepEqual(await readdir(dir),before);}finally{await rm(dir,{recursive:true,force:true})}
});

test('inspect reads actual writer output and requires opt in for retained exchanges',async()=>{
 const {LdjsonWriter}=await import('../dist/ldjson.js');const {createEvidenceStore}=await import('../dist/evidence.js');const dir=await mkdtemp(join(tmpdir(),'inspect-native-'));
 try{const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});for(const [outcome,ms] of [['passed',10],['failed_error_code',1000]])await writer.add({timestampMs:1000,scenarioId:'cart',scenarioRef:'checkout',executor:'jmeter',label:'checkout',sampleKind:'transaction',outcome,elapsedMs:ms,...(outcome==='failed_error_code'?{error:{code:'503',message:'unavailable'}}:{})});await writer.finalize();
 const store=createEvidenceStore({path:join(dir,'maxoperf-error-bodies.fixture.json'),runnerId:'r',enabled:true});store.record({scenario_id:'cart',scenario_ref:'checkout',executor:'jmeter',label_id:'checkout',sample_label:'checkout',timestamp:1000,duration_ms:1000,response_code:'503',response_message:'unavailable',error_key:'503',capture_source:'test',request:{method:'GET',url:'https://fixture.invalid',body:null},response:{status:503,body:'try later'}});store.flush();
 const initial=spawnSync(process.execPath,['dist/cli.js','inspect',dir],{encoding:'utf8'});assert.equal(initial.status,0,initial.stderr);const hidden=JSON.parse(initial.stdout);assert.equal(hidden.summary.count,2);assert.equal(hidden.evidence_retained,true);assert.equal('evidence' in hidden,false);assert.doesNotMatch(initial.stdout,/try later/);
 const explicit=spawnSync(process.execPath,['dist/cli.js','inspect',dir,'--show-evidence'],{encoding:'utf8'});assert.equal(explicit.status,0,explicit.stderr);assert.match(explicit.stdout,/try later/);
 }finally{await rm(dir,{recursive:true,force:true})}
});

test('manifested same-run reporter streams preserve weighted cohorts and retained browser evidence in the CLI',async()=>{
 const dir = fileURLToPath(new URL('./fixtures/inspect-manifest/',import.meta.url));
 const run = (...args) => {
   const result = spawnSync(process.execPath,['dist/cli.js','inspect',dir,...args],{encoding:'utf8'});
   assert.equal(result.status,0,result.stderr);
   return JSON.parse(result.stdout);
 };
 const all = run();
 assert.equal(all.summary.count,20);
 assert.equal(all.summary.p95Ms,10);
 assert.equal(all.summary.p99Ms,533);
 assert.equal(all.summary.knownFailures,1);
 assert.equal(all.evidence_retained,true);
 assert.equal(Object.hasOwn(all,'evidence'),false);
 const passed = run('--filter=passed');
 assert.equal(passed.summary.count,19);
 assert.deepEqual(run('--filter=passed','--show-evidence').evidence,[]);
 assert.equal(passed.summary.p99Ms,10);
 const failed = run('--filter=failed_assertion','--show-evidence');
 assert.equal(failed.summary.count,1);
 assert.equal(failed.summary.p95Ms,533);
 assert.equal(failed.evidence.length,3);
 assert.ok(failed.evidence.every(item=>item.capture_source==='playwright-trace' && item.response.status===503 && item.response.body_text==='catalog unavailable'));
});

test('plain inspection emits stable screen-reader text without controls or captured bodies by default',()=>{
 const folder='test/fixtures/inspect-manifest';
 const inspect=(...args)=>spawnSync(process.execPath,['dist/cli.js','inspect',folder,'--plain',...args],{encoding:'utf8'});
 const all=inspect();assert.equal(all.status,0,all.stderr);
 assert.match(all.stdout,/all transactions 20, known failures 1, p95 10 ms/);
 assert.doesNotMatch(all.stdout,/\x1b|catalog unavailable/);
 const failed=inspect('--filter=failed_assertion','--show-evidence');
 assert.equal(failed.status,0,failed.stderr);assert.match(failed.stdout,/failed_assertion transactions 1/);
 assert.match(failed.stdout,/catalog unavailable/);
});

async function managedFixture(t) {
 const dir = await mkdtemp(join(tmpdir(),'inspect-managed-'));
 t.after(()=>rm(dir,{recursive:true,force:true}));
 await cp(new URL('./fixtures/inspect-manifest/',import.meta.url),dir,{recursive:true});
 return dir;
}
test('incomplete, retired and conflicting managed artifact sets fail closed',async t=>{
 const manifest='maxoperf-scenarios.json';
 const catalog='maxoperf-kpis.00-scn-0000000001.ldjson', checkout='maxoperf-kpis.01-scn-0000000002.ldjson';
 const evidence='maxoperf-error-bodies.browser.json';
 const rewrite = async (dir,name,transform) => {
   const path = join(dir,name);
   await writeFile(path,transform(await readFile(path,'utf8')));
 };
 const mutate = [
   ['missing manifest',dir=>rm(join(dir,manifest)),/manifest/],
   ['second manifest',dir=>cp(join(dir,manifest),join(dir,'maxoperf-scenarios.1.json')),/manifest/],
   ['duplicate execution identity',dir=>rewrite(dir,manifest,text=>text.replace('"executionIndex": 1','"executionIndex": 0')),/manifest/],
   ['missing declared KPI stream',dir=>rm(join(dir,checkout)),/Missing KPI/],
   ['local KPI alongside named',dir=>cp(join(dir,catalog),join(dir,'maxoperf-kpis.ldjson')),/conflicting/i],
   ['retired per-scenario file',dir=>cp(join(dir,catalog),join(dir,catalog.replace('.ldjson','.1.ldjson'))),/undeclared/],
   ['conflicting KPI identity',dir=>cp(join(dir,catalog),join(dir,checkout)),/conflicts/],
   ['conflicting evidence identity',dir=>rewrite(dir,evidence,text=>text.replaceAll('"scenario_ref":"checkout"','"scenario_ref":"catalog"')),/conflicts/],
   ['duplicate population',async dir=>appendFile(join(dir,catalog),await readFile(join(dir,catalog))),/duplicate/i],
   ['duplicate evidence slot',dir=>rewrite(dir,evidence,text=>{const rows=JSON.parse(text);return JSON.stringify([...rows,rows[0]])}),/duplicate/i],
   ['mixed explicit run IDs',async dir=>{
     for (const [file,id] of [[catalog,'one'],[checkout,'two']]) await rewrite(dir,file,text=>text.trimEnd().split('\n').map(line=>JSON.stringify({...JSON.parse(line),run_id:id})).join('\n')+'\n');
   },/run IDs/],
 ];
 for (const [name,change,message] of mutate) await t.test(name,async child=>{
   const dir=await managedFixture(child);
   await change(dir);
   await assert.rejects(loadInspection(dir),message);
 });
});
test('a scoped untimed sidecar preserves absent timing across scenario files',async t=>{
 const dir=await managedFixture(t);
 const {LdjsonWriter}=await import('../dist/ldjson.js');
 const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});
 await writer.add({timestampMs:1000,scenarioId:'scn-0000000002',scenarioRef:'checkout',executor:'playwright',
   label:'checkout',sampleKind:'transaction',outcome:'failed_assertion',elapsedMs:null});
 await writer.finalize();
 for (const stream of ['maxoperf-kpis','maxoperf-errors','miniperf-untimed']) {
   await rename(join(dir,stream+'.ldjson'),join(dir,stream+'.01-scn-0000000002.ldjson'));
 }
 const {aggregate}=await loadInspection(dir);
 assert.equal(aggregate.snapshot().count,20);
 assert.equal(aggregate.snapshot().knownFailures,1);
 assert.equal(aggregate.snapshot().p95Ms,null);
 assert.equal(aggregate.snapshot({outcome:'passed'}).p95Ms,10);
 assert.equal(aggregate.snapshot({scenarioRef:'checkout'}).timingAvailable,false);
});
test('a materialized snapshot can exceed the unique-body ring size',async t=>{
 const {createEvidenceStore}=await import('../dist/evidence.js');
 const dir=await managedFixture(t), path=join(dir,'maxoperf-error-bodies.browser.json');
 const store=createEvidenceStore({path,runnerId:'inspection',enabled:true});
 const body='a'.repeat(65536);
 for (let i=0;i<350;i++) {
   assert.equal(store.record({scenario_id:'scn-0000000002',scenario_ref:'checkout',executor:'playwright',
     label_id:'item-'+i,sample_label:'checkout',timestamp:1000,duration_ms:null,response_code:'503',
     response_message:'Unavailable',error_key:'503',capture_source:'fixture',request:{method:'GET',url:null},
     response:{status:503,body}}),'accepted');
 }
 await store.finish();
 assert.ok((await stat(path)).size>64*1024*1024);
 const saved=await loadInspection(dir);
 assert.equal(saved.evidence.length,350*3);
 assert.equal(saved.evidence.at(-1).response.body_text.length,65536);
 await truncate(path,193*1024*1024+1);
 await assert.rejects(loadInspection(dir),/size limit/);
});
test('a merged local run can retain its original custom manifest IDs and stems',async t=>{
 const dir=await fixture();t.after(()=>rm(dir,{recursive:true,force:true}));
 await writeFile(join(dir,'maxoperf-scenarios.json'),JSON.stringify({version:1,scenarios:[
   {scenarioId:'cart',scenarioRef:'checkout',executor:'jmeter',executionIndex:0,artifactStem:'basket'}]}));
 const saved=await loadInspection(dir);
 assert.equal(saved.aggregate.snapshot().count,2);
});

// feature: cliFlags/help
test('help and saved inspection do not initialize the run engine',async t=>{
  const dir=await fixture(); t.after(()=>rm(dir,{recursive:true,force:true}));
  // Fail at module load, independently of machine speed. Run-time limits belong to the PTY tests.
  const hook=`export async function resolve(specifier,context,next) {
    const result=await next(specifier,context);
    if(result.url.endsWith('/dist/session.js')) throw new Error('Unnecessary run engine import');
    return result;
  }`;
  const source=`import {register} from 'node:module';register(${JSON.stringify('data:text/javascript,'+encodeURIComponent(hook))},import.meta.url);`;
  const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
  const run=args=>spawnSync(process.execPath,['--import','data:text/javascript,'+encodeURIComponent(source),cli,...args],{cwd:dir,encoding:'utf8'});
  const help=run(['--help']);assert.equal(help.status,0,help.stderr);assert.match(help.stdout,/Usage: miniperf/);
  const saved=run(['inspect',dir]);assert.equal(saved.status,0,saved.stderr);assert.equal(JSON.parse(saved.stdout).summary.count,2);
  const invalid=run(['--help','--unknown']);assert.equal(invalid.status,2);assert.match(invalid.stderr,/unknown/i);
});

const cli=fileURLToPath(new URL('../dist/cli.js',import.meta.url));
const kpi=(second,sample_kind,step_label,outcome,count,ms)=>({...row(outcome,count,ms),timestamp:second,sample_kind,step_label});
/** One run folder: a scenario total and one named request. */
async function saved(root,name,{ms=40,failed=0,request='Get order',summary,project='shop',at='09:40'}={}){
  const dir=join(root,name);await mkdir(dir,{recursive:true});
  const rows=['transaction','request'].flatMap(kind=>{const step=kind==='request'?request:'';
    return [kpi(1000,kind,step,'all',500,ms),kpi(1000,kind,step,'passed',500-failed,ms),
      ...(failed?[kpi(1000,kind,step,'failed_assertion',failed,ms)]:[])];});
  await writeFile(join(dir,'maxoperf-kpis.ldjson'),rows.map(JSON.stringify).join('\n')+'\n');
  await writeFile(join(dir,'run-summary.json'),typeof summary==='string'?summary:JSON.stringify(summary??{schemaVersion:'1.0.0',project,
    startedAt:'2026-12-22T'+at+':00.000Z',durationMs:1000,
    criteria:[{rule:'fail > 1%',position:{rule:1},status:failed?'failed':'ok',actual:failed/5,unit:'%'}],
    failures:failed?Array.from({length:12},(_,i)=>({step:'Step '+i,path:'scenarios.s.steps.'+i,file:'shop.yaml',line:i+1,scenario:'s',
      action:'GET http://x/'+i,status:200,elapsedMs:3,subject:'$.state',reason:'JSON value differs',expected:'confirmed',count:1})):[]}));
  return dir;
}
async function workspace(t){
  const root=await mkdtemp(join(tmpdir(),'inspect last-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const run=(...args)=>spawnSync(process.execPath,[cli,'inspect',...args],{cwd:root,encoding:'utf8'});
  const last=async(...dirs)=>{await mkdir(join(root,'.miniperf'),{recursive:true});await writeFile(join(root,'.miniperf/last-run'),dirs.join('\n')+'\n');};
  return {root,run,last};
}
const missing='No run found here. Run a test first, or give a results folder: miniperf inspect PATH\n';

test('bare inspect opens the last run, and says when there is none or its folder is gone',async t=>{
  const {root,run,last}=await workspace(t);
  let result=run();assert.equal(result.status,2,result.stderr);assert.equal(result.stderr,missing);
  await last(join(root,'gone'));result=run();assert.equal(result.status,2);assert.equal(result.stderr,missing);
  const old=await saved(root,'old'),now=await saved(root,'now',{failed:12});
  await last(now,old);
  result=run();assert.equal(result.status,0,result.stderr);
  const output=JSON.parse(result.stdout);
  assert.equal(output.run.failures.length,12);assert.equal(output.summary.knownFailures,12);
  assert.deepEqual(validate('inspect-summary','1.4.0',output),[]);
  result=run('--plain');assert.equal(result.status,0,result.stderr);
  assert.equal(result.stdout.match(/^✗ Step \d+ +shop\.yaml:\d+$/gm).length,12);
  assert.match(result.stdout,/\$\.state {2}expected "confirmed"\n/);
  assert.match(result.stdout,/Failure criteria\n {2}Result +Fails when +Actual\n {2}FAILED +fail > 1% +2\.4 %/);
  assert.doesNotMatch(result.stdout,/got |more failed/);
});

test('a folder without a readable run summary opens as before',async t=>{
  const {root,run}=await workspace(t);
  for(const summary of ['{"schemaVersion":"9.0.0"}','not json']){
    const dir=await saved(root,'bad',{summary});
    const result=run(dir);assert.equal(result.status,0,result.stderr);
    assert.equal(JSON.parse(result.stdout).run,undefined);
    assert.match(result.stderr,/The run summary could not be read\./);
    assert.match(run(dir,'--plain').stdout,/The run summary could not be read\./);
  }
  await rm(join(root,'bad','run-summary.json'));
  const result=run('bad','--plain');assert.equal(result.status,0,result.stderr);
  assert.doesNotMatch(result.stdout,/summary|Failure criteria|✗/);
});

test('--compare prints the change per label and keeps exit 0',async t=>{
  const {root,run,last}=await workspace(t);
  const old=await saved(root,'old'),now=await saved(root,'now',{ms:120,failed:12,at:'10:00'});
  await last(now,old);
  const result=run('--compare');assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/^before +old +2026-12-22 09:40 UTC\nnow +now +2026-12-22 10:00 UTC\n\n +before +now +change\n/);
  assert.match(result.stdout,/\ncount +500 +500\nfailed +0 % +2\.4 % +\+2\.4 points\n/);
  for(const name of ['average','p50','p95','p99'])assert.match(result.stdout,new RegExp('\\n'+name+' Get order +40 ms +120 ms +\\+80 ms \\(\\+200 %\\)\\n'));
  assert.equal(run(now,'--compare').stdout,result.stdout);
  assert.equal(run('--compare',old).stdout,result.stdout);
  assert.equal(run('now','--compare','old').status,0);
  const request='GET https://u:pw1@h.test/a?token=SECRET1';
  await saved(root,'x',{request});await saved(root,'y',{request});
  const masked=run('y','--compare','x').stdout;
  assert.match(masked,/p95 GET https/);assert.doesNotMatch(masked,/pw1|SECRET1/);
});

test('--compare names missing labels, other projects and zero values',async t=>{
  const {root,run}=await workspace(t);
  await saved(root,'a',{ms:0});await saved(root,'b',{ms:5,project:'search',request:'Find'});
  let result=run('b','--compare','a');assert.equal(result.status,0,result.stderr);
  assert.match(result.stdout,/^Different projects: shop and search\.\n/);
  assert.match(result.stdout,/\np95 Find +— +5 ms\n/);assert.match(result.stdout,/\np95 Get order +0 ms +—\n/);
  assert.match(result.stdout,/\np95 checkout +0 ms +5 ms +\+5 ms\n/);
  const only=await saved(root,'c',{request:'Other'});
  await writeFile(join(only,'maxoperf-kpis.ldjson'),[{...row('all',1,1),label:'elsewhere'}].map(JSON.stringify).join('\n')+'\n');
  result=run('c','--compare','a');assert.match(result.stdout,/These runs share no label\./);
  assert.doesNotMatch(result.stdout,/p95/);assert.match(result.stdout,/\ncount +500 +1 /);
});

test('--compare refuses what it cannot answer',async t=>{
  const {root,run,last}=await workspace(t);
  const old=await saved(root,'old'),now=await saved(root,'now');
  const named='Name the earlier run: miniperf inspect DIR --compare EARLIER_DIR\n';
  assert.equal(run('--compare').stderr,missing);
  await last(now);
  let result=run('--compare');assert.equal(result.status,1);assert.equal(result.stderr,'No earlier run to compare with.\n');
  await last(now,join(root,'gone'));assert.equal(run('--compare').status,1);
  await last(now,old);
  for(const args of [['old','--compare'],['now','--compare','now']]){
    result=run(...args);assert.equal(result.status,2,args.join(' '));assert.equal(result.stderr,named);
  }
  result=run('--compare','--html','x.html');assert.equal(result.status,2);assert.equal(result.stderr,'Use --compare or --html, not both.\n');
});
