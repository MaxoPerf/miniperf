// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createRunOutput} from '../dist/run-output.js';
import {RunCriteria} from '../dist/run-criteria.js';
import {loadInspection} from '../dist/inspect.js';

// 80 passing checkouts at 40 ms and 20 failing ones at 400 ms: passed p95 is 40 ms,
// while p95 over all transactions is 400 ms and breaks a 150 ms rule.
const fixture=Array.from({length:100},(_,i)=>({elapsedMs:i<80?40:400,passed:i<80}));
const rule='p95>150ms, continue as failed';
const cli=resolve('dist/cli.js');

test('the CLI fails the 150 ms rule over all transactions and saves a 40 ms passed p95',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fixture-cli-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const at=Date.now()-60000;
  await writeFile(join(dir,'replay.jtl'),'timeStamp,elapsed,label,responseCode,responseMessage,success,bytes,Latency,Connect,allThreads,grpThreads\n'+
    fixture.map((s,i)=>`${at+i},${s.elapsedMs},checkout,${s.passed?200:500},x,${s.passed},10,5,1,1,1`).join('\n')+'\n');
  await writeFile(join(dir,'test.yml'),JSON.stringify({execution:[{executor:'external-results-loader','data-file':'replay.jtl'}],
    reporting:[{module:'passfail',criteria:[rule]}],settings:{'artifacts-dir':join(dir,'artifacts')}}));
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!key.startsWith('MAXOPERF_')));
  const {code,output}=await new Promise(done=>{
    const child=spawn(process.execPath,[cli,'test.yml'],{cwd:dir,env:{...env,HOME:dir},stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',c=>output+=c);child.stderr.on('data',c=>output+=c);
    child.on('close',code=>done({code,output}));
  });
  assert.equal(code,3,output);
  const {aggregate}=await loadInspection(join(dir,'artifacts'));
  assert.equal(aggregate.snapshot({outcome:'passed'}).p95Ms,40);
  assert.equal(aggregate.snapshot().p95Ms,400);
});

test('a managed runner reaches the same verdict and writes the passed population',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'fixture-managed-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const criteria=new RunCriteria({executions:[],services:[],reporting:[{module:'passfail',criteria:[rule]}]},()=>{});
  const output=await createRunOutput(dir,{},criteria,'runner-1',false,true);
  for(const [i,s] of fixture.entries()) await output.accept({kind:'observation',timestamp:1000+i,timestampMs:1000+i,
    scenarioId:'scn-0000000001',scenarioRef:'cart',executor:'journey',label:'checkout',sampleKind:'transaction',
    outcome:s.passed?'passed':'failed_assertion',elapsedMs:s.elapsedMs});
  await output.finish();
  assert.throws(()=>criteria.finish(),error=>error.exitCode===3);
  const rows=(await readFile(output.writer.kpiPath,'utf8')).trim().split('\n').map(JSON.parse).filter(row=>row.label==='checkout');
  const passed=rows.find(row=>row.outcome==='passed'),all=rows.find(row=>row.outcome==='all');
  assert.deepEqual(passed.rt_hist,{'40':80});
  assert.deepEqual(all.rt_hist,{'40':80,'400':20});
});
