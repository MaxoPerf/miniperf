// tier: integration
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {loadExecutors} from '../dist/executors/load.js';
import {runSchedule} from '../dist/scheduler.js';
import {createEvidenceStore, readEvidence} from '../dist/evidence.js';
import {errorSignature} from '../dist/error-identity.js';

const native = {skip:!process.env.MINIPERF_K6_PATH && 'set MINIPERF_K6_PATH to real k6',timeout:30000};
async function fixture(t, responder) {
  const dir=await mkdtemp(join(tmpdir(),'cohort-exchange-'));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const server=createServer(responder);
  server.listen(0,'127.0.0.1');await once(server,'listening');
  t.after(()=>{server.closeAllConnections();server.close();});
  return {dir,origin:'http://127.0.0.1:'+server.address().port};
}
async function start(t, f, requests, capture, concurrency, iterations, env={}) {
  let controller;const events=[],abort=new AbortController();
  const path=join(f.dir,'stored-'+capture+'.json');
  const store=createEvidenceStore({path,runnerId:'r',enabled:capture});
  const context={signal:abort.signal, registerCohort:x=>controller=x,reportFailure:error=>abort.abort(error),emit:async e=>{
    events.push(e);
    if(e.kind==='failed-exchange')store.record(e.evidence);
  }};
  const instance=await loadExecutors.k6.create({scenarioId:'scope',scenarioRef:'checkout',scenario:{requests},runnerId:'r',sessionId:'session',runId:'run',
    artifactsDir:f.dir,env,concurrency,iterations,'cohort-control':{'max-vus':concurrency},captureErrorBodies:capture},context);
  const done=runSchedule([{modules:[instance]}],{context,signal:abort.signal,checkIntervalMs:10}).then(()=>{store.flush();});
  done.catch(()=>{});t.after(async()=>{abort.abort();await done.catch(()=>{});});
  return {done,events,path,controller:()=>controller};
}
async function until(check){const deadline=Date.now()+10000;while(!check()){if(Date.now()>deadline)assert.fail('native target timed out');await sleep(20);}}

test('retiring and surviving k6 cohort workers deliver each failed exchange once for the admitted iteration',native,async t=>{
  const hits=[];
  const f=await fixture(t,async(req,res)=>{
    const chunks=[];for await(const chunk of req)chunks.push(chunk);
    const id=hits.length;
    const respond=()=>{res.writeHead(503,{'Content-Type':'text/plain','Set-Cookie':'token=fixture-response-secret'});res.end('server-witness-'+id);};
    hits.push({respond,body:Buffer.concat(chunks).toString(),requestAuth:req.headers.authorization});
    if(id>=2)respond();
  });
  const body='{"password":"fixture-body-secret","marker":"checkout"}';
  const run=await start(t,f,[{url:f.origin+'/fail?token=fixture-query-secret',method:'POST',headers:{Authorization:'Bearer fixture-header-secret','Content-Type':'application/json'},body,label:'same label'}],true,2,4);
  await until(()=>hits.length===2);
  const controller=run.controller();
  const shrink=controller.command({runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'shrink',kind:'concurrency',target:1,deadlineMs:10000});
  await until(()=>controller.snapshot().draining===1);
  hits.slice(0,2).forEach(hit=>hit.respond());
  const receipt=await shrink;assert.equal(receipt.status,'applied');
  await run.done;
  assert.equal(hits.length,4);assert.ok(hits.every(x=>x.body===body && x.requestAuth==='Bearer fixture-header-secret'));
  const all=run.events.filter(x=>x.kind==='failed-exchange'), samples=run.events.filter(x=>x.kind==='observation');
  assert.equal(samples.length,4);assert.equal(all.length,4);assert.deepEqual(all.map(x=>x.iteration).sort(),[0,1,2,3]);
  const actual=new Map(samples.map(x=>[x.iteration,x]));
  const partitions=new Map(samples.map(x=>[x.workerId,x.partitionId]));
  assert.equal(new Set(partitions.values()).size,2);
  assert.ok(samples.every(x=>x.partitionId && partitions.get(x.workerId)===x.partitionId && x.concurrency===1 && x.responseCode==='503'));
  for(const item of all){
    assert.equal(item.workerId,actual.get(item.iteration)?.workerId);
    assert.equal(item.requestIndex,0);
    assert.equal(item.evidence.scenario_id,'scope');assert.equal(item.evidence.scenario_ref,'checkout');
    assert.equal(item.evidence.response.status,503);assert.equal(item.evidence.error_key,errorSignature('503','Response code: 503'));
    assert.equal(actual.get(item.iteration).outcome,'failed_error_code');
  }
  assert.equal(new Set(all.filter(x=>x.iteration<2).map(x=>x.workerId)).size,2);
  assert.ok(all.filter(x=>x.iteration>=2).every(x=>x.workerId===receipt.observed.workers[0].id));
  const rows=readEvidence(run.path),recent=rows.filter(x=>x.role==='last_n');
  assert.deepEqual(recent.map(x=>x.response.body_text).sort(),['server-witness-0','server-witness-1','server-witness-2','server-witness-3']);
  assert.ok(rows.every(x=>JSON.parse(x.request.body_text).marker==='checkout'));
  assert.doesNotMatch(JSON.stringify(rows),/fixture-(query|header|body|response)-secret/);
  const stdoutFiles=(await readdir(f.dir,{recursive:true})).filter(x=>x.endsWith('.stdout'));
  assert.equal(stdoutFiles.length,2);
  for (const file of stdoutFiles) assert.doesNotMatch(await readFile(join(f.dir,file),'utf8'),/MP_CAPTURE:|fixture-(header|body|response)-secret/);
});

test('native k6 cohort handles binary, empty, lost connections and redirects independently of capture and native counts',native,async t=>{
  const bytes=Buffer.alloc(310000,0xfe);const hits=[];
  const f=await fixture(t,(req,res)=>{
    hits.push(req.method+' '+req.url);
    if(req.url==='/start'){res.writeHead(302,{Location:'/final'});return res.end();}
    if(req.url==='/drop')return req.socket.destroy();
    res.writeHead(req.url==='/ok'?200:503,{'Content-Type':req.url==='/binary'?'application/octet-stream':'text/plain'});
    res.end(req.url==='/binary'?bytes:req.url==='/empty'?'':req.url);
  });
  const text='😀'.repeat(66401);
  const requests=['/binary','/empty','/drop','/start','/ok'].map(path=>({url:f.origin+path,method:['/start','/drop','/binary'].includes(path)?'POST':'GET',label:path,...(path==='/start'&&{body:'initial only'}),...(path==='/binary'&&{body:text})}));
  for(const enabled of [false,true]){
    const run=await start(t,f,requests,enabled,1,1);await run.done;
    const metrics=run.events.filter(x=>x.kind==='observation');
    assert.equal(metrics.length,6);assert.equal(metrics.filter(x=>x.outcome==='failed_error_code').length,4);
    if(!enabled){
      assert.equal(run.events.filter(x=>x.kind==='failed-exchange').length,0);
      const worker=(await readdir(f.dir,{recursive:true})).find(x=>x.endsWith('worker.js'));
      const source=await readFile(join(f.dir,worker),'utf8');
      assert.doesNotMatch(source,/MP_CAPTURE:/);
      const workload=source.split('\n').filter(line=>line.includes('http.request('));
      assert.equal(workload.length,requests.length);
      for (const request of workload) assert.doesNotMatch(request,/responseType/);
      const bridge=source.split('\n').find(line=>line.startsWith('const call=(path)=>'));
      assert.match(bridge,/MINIPERF_COHORT_ORIGIN.*responseType:'text'/);
      continue;
    }
    const rows=Object.fromEntries(readEvidence(run.path).filter(x=>x.role==='first').map(x=>[x.sample_label,x]));
    assert.deepEqual(Object.keys(rows).sort(),['/binary','/drop','/empty','/start']);
    assert.equal(rows['/binary'].response.body_encoding,'base64');assert.equal(rows['/binary'].response.body_bytes,310000);
    assert.equal(rows['/binary'].response.body_truncated,true);assert.deepEqual(Buffer.from(rows['/binary'].response.body_text,'base64'),bytes.subarray(0,65536));
    assert.equal(rows['/binary'].request.body_bytes,Buffer.byteLength(text));assert.equal(rows['/binary'].request.body_text,'😀'.repeat(16384));
    assert.equal(rows['/binary'].request.body_truncated,true);
    assert.equal(rows['/empty'].response.body_availability,'known_empty');
    assert.equal(rows['/drop'].response.status,null);assert.equal(rows['/drop'].response.body_availability,'unavailable');
    const redirected=rows['/start'];assert.equal(redirected.response.body_text,'/final');assert.equal(redirected.request.url,f.origin+'/final');
    assert.equal(redirected.request.body_availability,'unavailable');assert.equal(redirected.request.method,'');
  }
  assert.equal(hits.length,12);assert.equal(hits.filter(x=>x==='GET /final').length,2);
});

test('force stopping a second held iteration retains the completed failure once and omits the unfinished exchange', native, async t=>{
  let hits=0;
  const closedResponses=[];
  const f=await fixture(t,(_req,res)=>{
    hits++;
    if(hits%2){res.writeHead(503,{'Content-Type':'text/plain'});res.end('first response');}
    else closedResponses.push(once(res,'close'));
  });
  for(const enabled of [false,true]){
    const before=hits;
    const run=await start(t,f,[{url:f.origin+'/work',label:'work'}],enabled,1,2);
    await until(()=>hits===before+2);
    const stop=await run.controller().command({runId:'run',sessionId:'session',revision:1,previousRevision:0,correlationId:'stop',kind:'stop',mode:'force',deadlineMs:10000});
    assert.equal(stop.status,'applied');await run.done;
    // The target observes the TCP close independently of the child process exit.
    await closedResponses.at(-1);
    const samples=run.events.filter(x=>x.kind==='observation');
    assert.equal(samples.length,1);assert.equal(samples[0].outcome,'failed_error_code');
    const captured=run.events.filter(x=>x.kind==='failed-exchange');
    assert.equal(captured.length,enabled?1:0);
    if(enabled){
      assert.equal(captured[0].iteration,0);
      assert.equal(readEvidence(run.path).filter(x=>x.role==='last_n').length,1);
    }
  }
  assert.equal(closedResponses.length,2);
});

test('cohort capture keeps its raw exchange marker out of a configured k6 console log',native,async t=>{
  const f=await fixture(t,(_req,res)=>{res.writeHead(503);res.end('witness');});
  const run=await start(t,f,[{url:f.origin+'/fail',label:'fail'}],true,1,1,{K6_CONSOLE_OUTPUT:join(f.dir,'user-console.log')});
  await run.done;
  assert.equal(run.events.filter(x=>x.kind==='failed-exchange').length,1);
  assert.equal((await readdir(f.dir)).includes('user-console.log'),false);
});
