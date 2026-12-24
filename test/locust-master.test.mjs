// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {mkdtemp,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {locustPlan} from '../dist/executors/load/locust.js';

const cli=resolve('dist/cli.js'),exec=promisify(execFile),binary=process.env.MINIPERF_LOCUST_PATH;
test('Locust master requires workers and preserves the imported worker divisor',async()=>{
  const plan=load=>locustPlan(load,{script:'work.py'},'.');
  for(const workers of [undefined,0,-1,'abc',1.5,true])await assert.rejects(plan({master:true,workers}),/workers/);
  await assert.rejects(plan({workers:1}),/master/);
  await assert.rejects(plan({master:'true',workers:2}),/boolean/);
  await assert.rejects(plan({master:true,workers:2,'live-control':{}}),/live control/);
  assert.equal((await plan({concurrency:5})).args[3],'5');
  const {args,limit}=await plan({master:true,workers:'2',concurrency:5,iterations:4});
  assert.equal(limit,12);
  assert.equal(args[args.indexOf('--users')+1],'3');
  assert.equal(args[args.indexOf('--expect-workers')+1],'2');
  assert.ok(args.includes('--master'));
  assert.equal((await plan({master:true,workers:2})).limit,0);
});

for(const failing of [true,false])test('Locust master merges two independent workers '+(failing?'including final failures':'with successful responses'), {skip:!binary,timeout:55000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const hits=[];
  const target=createServer((req,res)=>{
    hits.push(req.url);
    res.writeHead(failing&&req.url==='/west'?503:200,{'Content-Length':2}).end('ok');
  });
  const reserve=createServer();
  for(const server of [target,reserve]){server.listen(0,'127.0.0.1');await once(server,'listening');}
  t.after(()=>{if(target.listening)target.close();});
  const port=String(reserve.address().port);
  await new Promise(resolve=>reserve.close(resolve));
  const env={...process.env,HOME:dir,LOCUST_MASTER_BIND_HOST:'127.0.0.1',LOCUST_MASTER_BIND_PORT:port,LOCUST_EXPECT_WORKERS_MAX_WAIT:'12'};
  const out=join(dir,'out');
  await writeFile(join(dir,'work.py'),`import os
from locust import HttpUser,task,constant
class Shop(HttpUser):
    wait_time = constant(0.35)
    @task
    def order(self):
        self.client.get('/'+os.environ['SIDE'],name='order')
`);
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{artifactsDir:out},execution:[
    {executor:'locust',master:true,workers:2,concurrency:4,holdFor:'5s',scenario:'shop'}],
    scenarios:{shop:{script:'work.py',defaultAddress:'http://127.0.0.1:'+target.address().port}}}));
  const args={cwd:dir,env,signal:t.signal,timeout:35000};
  const controller=exec(process.execPath,[cli,'-n','run.json'],args).catch(error=>error);
  const jobs=['east','west'].map(SIDE=>exec(binary,['-f','work.py','--worker','--master-host','127.0.0.1','--master-port',port,
    '--only-summary'],{...args,env:{...env,SIDE}}));
  const workers=jobs.map(job=>job.catch(error=>error));
  const result=await controller;
  if(!hits.length)for(const job of jobs)job.child?.kill();
  const logs=await Promise.all(workers);
  await new Promise((resolve,reject)=>target.close(error=>error?reject(error):resolve()));
  const native=(await readdir(out)).find(name=>name.startsWith('locust-'));
  const detail=[result,...logs].map(x=>x.stdout+x.stderr).join('\n')+(native?await readFile(join(out,native,'stderr.log'),'utf8').catch(()=>''):'');
  assert.equal(result.code,failing?1:undefined,detail);
  assert.deepEqual([...new Set(hits)].sort(),['/east','/west'],detail);
  assert.ok(logs.every(job=>!job.killed && !job.signal),detail);
  const {summary}=JSON.parse((await exec(process.execPath,[cli,'inspect',out,'--tier=request'],args)).stdout);
  assert.equal(summary.count,hits.length);
  assert.equal(summary.knownFailures,failing?hits.filter(x=>x==='/west').length:0);
  assert.ok(summary.avgRtSeconds>0,JSON.stringify(summary));
  assert.equal(summary.p95Ms,null);
  if(!failing)assert.match(detail,new RegExp('Completed · '+hits.length+' samples'));
  const read=async (name,root=out)=>(await readFile(join(root,'maxoperf-'+name+'.ldjson'),'utf8')).trim().split('\n').filter(Boolean).map(JSON.parse);
  const kpis=(await read('kpis')).filter(row=>row.label==='order'&&row.outcome==='all');
  const sum=field=>kpis.reduce((n,row)=>n+row[field],0);
  assert.equal(sum('count'),hits.length,detail);
  assert.equal(sum('bytes'),2*hits.length);
  assert.equal(sum('fail'),failing?hits.filter(x=>x==='/west').length:0);
  assert.ok(kpis.some(row=>row.concurrency===2),detail);
  assert.ok(kpis.every(row=>row.sample_kind==='request' && row.sum_rt_ms>0 && !row.rt_hist));
  assert.equal((await read('errors')).filter(row=>row.label==='order').reduce((n,r)=>n+r.sample_count,0),sum('fail'));

  // Both workers have exited and the target has closed. Only the master's
  // raw deltas are input to this second run, including the final failure report.
  assert.ok(native,detail);
  const replay=join(dir,'replayed');
  await writeFile(join(dir,'replay.json'),JSON.stringify({
    settings:{artifactsDir:replay},
    execution:[{executor:'external-results-loader',scenario:'shop'}],
    scenarios:{shop:{dataFormat:'locust-workers',dataFile:join('out',native,'samples.jsonl')}},
  }));
  const offline={cwd:dir,env:{HOME:dir,PATH:'',MINIPERF_LOCUST_PATH:join(dir,'absent-locust')},
    signal:t.signal,timeout:10000};
  await exec(process.execPath,[cli,'-n','-q','replay.json'],offline);
  const report=await exec(process.execPath,[cli,'inspect',replay,'--tier=request'],offline);
  const restored=JSON.parse(report.stdout).summary;
  for(const field of ['count','knownFailures','sumRtMs','avgRtSeconds','bytes','concurrency','errors'])
    assert.deepEqual(restored[field],summary[field],field);
  assert.equal(restored.bytes,2*hits.length);
  assert.equal(restored.p95Ms,null);
  assert.equal(restored.errors.reduce((total,row)=>total+row.count,0),sum('fail'));

  // The final gauge may be zero after shutdown. Compare each measured second
  // to prove simultaneous workers are still counted together during the run.
  const metrics=rows=>rows.map(({timestamp,count,fail,sum_rt_ms,bytes,concurrency,rt_hist})=>
    [timestamp,count,fail,sum_rt_ms,bytes,concurrency,rt_hist]);
  const replayed=(await read('kpis',replay)).filter(row=>row.label==='order'&&row.outcome==='all');
  assert.deepEqual(metrics(replayed),metrics(kpis));
});

test('Locust master retains late worker deltas, distinct producers and missing timings',async()=>{
  const {LocustWorkers}=await import('../dist/executors/load/locust-workers.js');
  const reports=new LocustWorkers('source');
  function report(worker){
    return {kind:'worker',worker,users:1,stats:[{name:'shared',method:'GET',num_requests:3,num_failures:0,
      num_reqs_per_sec:{1700000000:2,1700000001:1},num_fail_per_sec:{},total_response_time:45,total_content_length:7}],errors:{}};
  }
  assert.equal(reports.add(report('east')),3);
  assert.equal(reports.add(report('west')),3);
  const late=report('east');
  late.stats[0].num_none_requests=1;
  reports.add(late);
  const rows=[...reports.finish('shop','orders')].map(e=>e.row);
  assert.deepEqual(rows.map(r=>[r.count,r.concurrency,r.bytes]),[[6,2,15],[3,2,6]]);
  assert.ok(rows.every(r=>r.sum_rt_ms===undefined));
  assert.deepEqual([...reports.finish('shop','orders')],[]);
  const broken=report('west');
  broken.stats[0].num_requests=5;
  assert.throws(()=>reports.add(broken),/Inconsistent/);
});

test('Locust master waits for missing workers and never runs the generated workload locally',{skip:!binary,timeout:25000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'workers-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let calls=0;
  const target=createServer((req,res)=>{calls++;res.end('unexpected');});
  const reserve=createServer();
  for(const s of [target,reserve]){s.listen(0,'127.0.0.1');await once(s,'listening');}
  t.after(()=>target.close());
  const port=String(reserve.address().port);
  await new Promise(resolve=>reserve.close(resolve));
  const out=join(dir,'out');
  await writeFile(join(dir,'run.json'),JSON.stringify({settings:{artifactsDir:out},execution:[
    {executor:'locust',master:true,workers:1,holdFor:'2s',scenario:'shop',
      env:{LOCUST_MASTER_BIND_PORT:port,LOCUST_EXPECT_WORKERS_MAX_WAIT:'1'}}],
    scenarios:{shop:{requests:['http://127.0.0.1:'+target.address().port+'/']}}}));
  await assert.rejects(exec(process.execPath,[cli,'-n','run.json'],{cwd:dir,env:{...process.env,HOME:dir},signal:t.signal,timeout:18000}),
    error=>error.code===1);
  const native=(await readdir(out)).find(name=>name.startsWith('locust-'));
  assert.match(await readFile(join(out,native,'stderr.log'),'utf8'),/Gave up waiting for workers/);
  assert.equal(calls,0);
});
