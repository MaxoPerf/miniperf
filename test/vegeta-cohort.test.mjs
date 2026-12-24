// tier: e2e
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {connect} from 'node:net';
import {createHash} from 'node:crypto';
import {CohortController} from '../dist/control.js';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {mkdtemp,mkdir,readFile,readdir,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

const cli=resolve('dist/cli.js');
async function until(fn,timeout=14000) {
  const end=Date.now()+timeout;
  while(Date.now()<end) {const result=await fn();if(result)return result;await delay(20);}
  throw Error('Timed out waiting for a measured control effect');
}
async function rpc(path,request) {
  const socket=connect(path);let body='';
  try {
    await once(socket,'connect');socket.write(JSON.stringify({...request,token:'loopback-only-token-93'})+'\n');
    for await(const chunk of socket)body+=chunk;
    return JSON.parse(body);
  } finally {socket.destroy();}
}

for(const capture of [true,false])test('native Vegeta finite cohort drains active requests with capture '+capture,
  {skip:!process.env.MINIPERF_VEGETA_PATH,timeout:35000},async t=>{
  const dir=await mkdtemp(join(tmpdir(),'vegeta-cohort-')),out=join(dir,'results'),socket=join(dir,'control.sock');
  const raw=join(dir,'private');await mkdir(raw);
  const hits=[];let interrupted=0;
  const server=createServer((req,res)=>{
    const hit={attack:req.headers['x-vegeta-attack'],label:req.url.slice(1),time:performance.now(),done:false};
    hit.finish=(code=200)=>{hit.done=true;hit.elapsedMs=performance.now()-hit.time;res.writeHead(code,{'Content-Type':'text/plain'});res.end(code===503?'held 503 fixture':'ok');};
    hits.push(hit);res.on('close',()=>{if(!hit.done)interrupted++;});
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');
  const plan=join(dir,'plan.json'),origin='http://127.0.0.1:'+server.address().port;
  await writeFile(plan,JSON.stringify({settings:{'artifacts-dir':out,captureErrorBodies:capture,'check-interval':'20ms'},
    execution:{executor:'vegeta',scenario:'checkout',concurrency:1,throughput:2,iterations:6,'cohort-control':{'max-vus':2}},
    scenarios:{checkout:{requests:['even','odd'].map(label=>({label,url:origin+'/'+label}))}},
    reporting:[{module:'passfail',criteria:[{tier:'request',subject:'fail',condition:'>',threshold:0,stop:false}]}]}));
  const child=spawn(process.execPath,[cli,'-n','--quiet',plan],{cwd:dir,env:{...process.env,HOME:dir,TMPDIR:raw,
    MINIPERF_CONTROL_SOCKET:socket,MINIPERF_CONTROL_TOKEN:'loopback-only-token-93',MINIPERF_CONTROL_RUN_ID:'run-1',MAXOPERF_RUNNER_ID:'local-1'},stdio:['ignore','pipe','pipe']});
  let logs='';child.stdout.on('data',x=>logs+=x);child.stderr.on('data',x=>logs+=x);
  const closed=once(child,'close');t.after(async()=>{
    hits.filter(x=>!x.done).forEach(x=>x.finish());if(child.exitCode===null && child.signalCode===null)child.kill('SIGINT');
    await closed;server.closeAllConnections();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});
  });
  const targets=()=>rpc(socket,{id:'list',op:'targets'});
  const actor=await until(async()=>{
    if(child.exitCode!==null)throw Error(logs);
    try{return (await targets()).targets?.find(x=>x.actorId==='vegeta:1' && x.observed?.workers?.length===1);}catch{return;}
  });
  let revision=0;
  const command=(target,options={})=>{
    const cmd={runId:'run-1',sessionId:actor.sessionId,previousRevision:revision,revision:++revision,
      correlationId:'scale-'+revision,kind:'concurrency',target,deadlineMs:8000,...options};
    return rpc(socket,{id:cmd.correlationId,actorId:actor.actorId,op:'command',command:cmd}).then(x=>x.receipt);
  };
  const appeared=i=>until(()=>hits[i]);
  await appeared(0);
  assert.equal(actor.observed.rate,2);assert.equal(actor.observed.throughputUnit,'requests/s');
  const initial=actor.observed.workers[0].id;
  const name=id=>'miniperf-'+createHash('sha256').update(JSON.stringify([actor.runId,actor.sessionId])).update(id).digest('hex').slice(0,24);
  assert.deepEqual(actor.capabilities.map(c=>c.kind),['concurrency']);assert.equal(hits[0].attack,name(initial));
  const grown=await command(2);assert.equal(grown.status,'applied');assert.equal(grown.observed.workers.length,2);
  await appeared(1);assert.equal(hits[1].attack,name(grown.observed.workers[1].id));
  const shrink=command(1);await until(async()=>(await targets()).targets[0].observed.draining===1);
  assert.equal(hits.length,2);await delay(150);hits[1].finish(503);
  const survivor=await shrink;assert.equal(survivor.status,'applied');assert.deepEqual(survivor.observed.workers.map(w=>w.id),[initial]);
  hits[0].finish();await appeared(2);assert.equal(hits[2].attack,hits[0].attack);
  const zero=command(0);await until(async()=>(await targets()).targets[0].observed.draining===1);
  hits[2].finish();const idle=await zero;assert.equal(idle.status,'applied');assert.equal(idle.observed.workers.length,0);
  await delay(600);assert.equal(hits.length,3);
  const regrown=await command(1);assert.equal(regrown.status,'applied');assert.notEqual(regrown.observed.workers[0].id,initial);
  for(let i=3;i<6;i++)(await appeared(i)).finish();
  assert.equal((await closed)[0],3,logs);
  assert.equal(interrupted,0);assert.equal(hits.length,6);assert.deepEqual(hits.map(x=>x.label),['even','odd','even','odd','even','odd']);
  assert.ok(hits.slice(3).every(x=>x.attack===hits[3].attack));assert.notEqual(hits[3].attack,hits[0].attack);
  const intervals=hits.slice(1).map((x,i)=>x.time-hits[i].time);
  // Wall time at the peer includes native process startup; verify the total pacing across grow, shrink and regrowth.
  assert.ok(hits.at(-1).time-hits[0].time>2100,intervals.join(','));
  const files=await readdir(out),kpi=files.find(x=>x.startsWith('maxoperf-kpi') && x.endsWith('.ldjson'));
  const rows=(await readFile(join(out,kpi),'utf8')).trim().split('\n').map(JSON.parse);
  const mass=(label,outcome)=>rows.filter(r=>r.sample_kind==='request' && r.label===label && r.outcome===outcome).reduce((n,r)=>n+r.count,0);
  assert.equal(mass('COMBINED','all'),6);assert.equal(mass('even','passed'),3);assert.equal(mass('odd','passed'),2);assert.equal(mass('odd','failed_error_code'),1);
  const scoped=files.find(x=>x.startsWith('miniperf-scoped-error-bodies.v1.'));
  const evidence=scoped?JSON.parse(await readFile(join(out,scoped),'utf8')):[];
  if(capture) {
    const last=evidence.filter(x=>x.role==='last_n');assert.equal(last.length,1);const [entry]=last;
    assert.equal(entry.sample_kind,'request');assert.equal(entry.scenario_id,'checkout');assert.equal(entry.sample_label,'odd');
    assert.equal(entry.response.status,503);assert.equal(entry.response.body_text,'held 503 fixture');assert.ok(entry.duration_ms>=100);
  } else assert.deepEqual(evidence,[]);
  assert.deepEqual(await readdir(raw),[]);
  if(process.env.MINIPERF_VEGETA_COHORT_RECEIPT) {
    await writeFile(process.env.MINIPERF_VEGETA_COHORT_RECEIPT+'-'+(capture?'on':'off')+'.json',JSON.stringify({
      capture,exit:child.exitCode,actor:actor.actorId,capabilities:actor.capabilities,
      observations:[actor.observed,grown.observed,survivor.observed,idle.observed,regrown.observed].map(s=>({revision:s.revision,target:s.target,
        rate:s.rate,unit:s.throughputUnit,workers:s.workers.map(w=>w.id)})),
      peer:hits.map(h=>({label:h.label,attack:h.attack,seenAfterMs:Math.round(h.time-hits[0].time),heldMs:Math.round(h.elapsedMs)})),
      interrupted,combinedRequests:mass('COMBINED','all'),failureCount:mass('odd','failed_error_code'),
      evidence:evidence.filter(x=>x.role==='last_n').map(x=>({label:x.sample_label,status:x.response.status,tier:x.sample_kind,elapsedMs:x.duration_ms,body:x.response.body_text})),
    },null,2)+'\n');
  }
});

test('finite cohort rate is shared across idle workers from the first admission',async()=>{
  const times=[];
  const cohort=new CohortController({runId:'r',sessionId:'s',runnerId:'n',scenarioId:'x',initialRate:12,throughputUnit:'requests/s',
    cases:[0,1,2,3,4],execute:async()=>{times.push(performance.now());}});
  cohort.start(3);await cohort.finished;
  assert.equal(times.length,5);
  for(let i=1;i<times.length;i++)assert.ok(times[i]-times[i-1]>=75,times.join(','));
});
