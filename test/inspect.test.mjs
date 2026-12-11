import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm, readdir } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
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
 try{const run=spawnSync('python3',['-c',runner,process.execPath,dir],{encoding:'utf8',timeout:16000});assert.equal(run.status,0,run.stderr);assert.match(run.stdout,/SAVED/);assert.match(run.stdout,/2 samples/);assert.match(run.stdout,/Passed/);assert.match(run.stdout,/1 samples/);assert.match(run.stdout,/\x1b\[\?1049l/);assert.deepEqual(await readdir(dir),before);}finally{await rm(dir,{recursive:true,force:true})}
});

test('inspect reads actual writer output and requires opt in for retained exchanges',async()=>{
 const {LdjsonWriter}=await import('../dist/ldjson.js');const {createEvidenceStore}=await import('../dist/evidence.js');const dir=await mkdtemp(join(tmpdir(),'inspect-native-'));
 try{const writer=await LdjsonWriter.create({directory:dir,flushIntervalMs:0});for(const [outcome,ms] of [['passed',10],['failed_error_code',1000]])await writer.add({timestampMs:1000,scenarioId:'cart',scenarioRef:'checkout',executor:'jmeter',label:'checkout',sampleKind:'transaction',outcome,elapsedMs:ms,...(outcome==='failed_error_code'?{error:{code:'503',message:'unavailable'}}:{})});await writer.finalize();
 const store=createEvidenceStore({path:join(dir,'maxoperf-error-bodies.fixture.json'),runnerId:'r',enabled:true});store.record({scenario_id:'cart',scenario_ref:'checkout',executor:'jmeter',label_id:'checkout',sample_label:'checkout',timestamp:1000,duration_ms:1000,response_code:'503',response_message:'unavailable',error_key:'503',capture_source:'test',request:{method:'GET',url:'https://fixture.invalid',body:null},response:{status:503,body:'try later'}});store.flush();
 const initial=spawnSync(process.execPath,['dist/cli.js','inspect',dir],{encoding:'utf8'});assert.equal(initial.status,0,initial.stderr);const hidden=JSON.parse(initial.stdout);assert.equal(hidden.summary.count,2);assert.equal(hidden.evidence_retained,true);assert.equal('evidence' in hidden,false);assert.doesNotMatch(initial.stdout,/try later/);
 const explicit=spawnSync(process.execPath,['dist/cli.js','inspect',dir,'--show-evidence'],{encoding:'utf8'});assert.equal(explicit.status,0,explicit.stderr);assert.match(explicit.stdout,/try later/);
 }finally{await rm(dir,{recursive:true,force:true})}
});
