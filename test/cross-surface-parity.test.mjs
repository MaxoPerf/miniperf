// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,writeFile,rm,cp,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRunOutput} from '../dist/run-output.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {loadInspection} from '../dist/inspect.js';

// TASK-1912 AC1/AC4: the 40/400 ms fixture must give the same filtered percentiles and the same
// verdict on the terminal run, on the uploaded (copied) artifacts and on the managed runner output.
const fixture=Array.from({length:100},(_,i)=>({elapsedMs:i<80?40:400,passed:i<80}));
const rule='p95>150ms, continue as failed';
const cli=resolve('dist/cli.js');
const pct=(a,filter)=>{const s=a.snapshot(filter);return {count:s.count,p50:s.p50Ms,p95:s.p95Ms,p99:s.p99Ms};};

async function terminal(dir){
  const at=Date.now()-60000;
  await writeFile(join(dir,'replay.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success,bytes,Latency,Connect,allThreads,grpThreads\n'+
    fixture.map((s,i)=>`${at+i},${s.elapsedMs},checkout,${s.passed?200:500},x,${s.passed},10,5,1,1,1`).join('\n')+'\n');
  await writeFile(join(dir,'test.yml'),JSON.stringify({execution:[{executor:'external-results-loader','data-file':'replay.jtl'}],
    reporting:[{module:'passfail',criteria:[rule]}],settings:{'artifacts-dir':join(dir,'artifacts')}}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('MAXOPERF_')));
  return new Promise(done=>{
    const c=spawn(process.execPath,[cli,'test.yml'],{cwd:dir,env:{...env,HOME:dir},stdio:['ignore','pipe','pipe']});
    let out='';c.stdout.on('data',d=>out+=d);c.stderr.on('data',d=>out+=d);c.on('close',code=>done({code,out}));
  });
}
async function managed(dir,samples,workerId){
  const criteria=new RunCriteria({executions:[],services:[],reporting:[{module:'passfail',criteria:[rule]}]},()=>{});
  const output=await createRunOutput(dir,{},criteria,workerId,false,true);
  for(const [i,s] of samples.entries()) await output.accept({kind:'observation',timestamp:1000+i,timestampMs:1000+i,
    scenarioId:'scn-0000000001',scenarioRef:'cart',executor:'journey',label:'checkout',sampleKind:'transaction',
    outcome:s.passed?'passed':'failed_assertion',elapsedMs:s.elapsedMs});
  await output.finish();
  let code=0;try{criteria.finish();}catch(e){code=e.exitCode;}
  return {code,output};
}

test('terminal, uploaded copy and managed output agree on filtered percentiles and verdict',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'parity-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const term=await terminal(dir);
  assert.equal(term.code,3,term.out);
  const upload=join(dir,'uploaded');await cp(join(dir,'artifacts'),upload,{recursive:true});
  const mdir=join(dir,'managed');await (await import('node:fs/promises')).mkdir(mdir);
  const mgd=await managed(mdir,fixture,'runner-1');
  assert.equal(mgd.code,3);
  const surfaces={terminal:await loadInspection(join(dir,'artifacts')),uploaded:await loadInspection(upload),managed:await loadInspection(mdir)};
  const view=s=>({passed:pct(s.aggregate,{outcome:'passed'}),all:pct(s.aggregate,undefined)});
  const base=view(surfaces.terminal);
  assert.equal(base.passed.p95,40);assert.equal(base.all.p95,400);
  assert.deepEqual(view(surfaces.uploaded),base);
  assert.deepEqual(view(surfaces.managed),base);
});

test('two workers each carrying half the fixture merge to the single-worker filtered percentiles',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'parity-merge-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  const {mkdir}=await import('node:fs/promises');
  const single=join(dir,'single');await mkdir(single);await managed(single,fixture,'runner-1');
  const a=join(dir,'a'),b=join(dir,'b');await mkdir(a);await mkdir(b);
  // interleave so each worker sees 40 passes and 10 failures
  const half=n=>fixture.filter((_,i)=>i%2===n);
  await managed(a,half(0),'runner-1');await managed(b,half(1),'runner-2');
  const s=await loadInspection(single);
  const ra=await loadInspection(a),rb=await loadInspection(b);
  const counts=x=>pct(x.aggregate,undefined).count;
  assert.equal(counts(ra)+counts(rb),counts(s));
  assert.equal(pct(ra.aggregate,{outcome:'passed'}).p95,40);
  assert.equal(pct(rb.aggregate,{outcome:'passed'}).p95,40);
});
